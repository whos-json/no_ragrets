"""No Ragrets: serves the call UI on localhost and relays prompts to an LLM backend.

Backends (picked in the UI):
  claude - Claude Code CLI in print mode (claude -p)
  codex  - OpenAI Codex CLI (codex exec)
  llama  - a running llama.cpp server (llama-server), OpenAI-compatible API

Settings (environment variables, all optional):
  PORT          port for this app                   default 8765
  CLAUDE_CMD    path to the claude executable       default: PATH, then ~/.local/bin/claude.exe
  CLAUDE_MODEL  model alias for claude -p           default haiku (fastest; try sonnet for better coaching)
  CODEX_CMD     path to the codex executable        default: PATH
  CODEX_MODEL   model for codex exec                default: codex's own default
  LLAMA_URL     base URL of llama-server            default http://127.0.0.1:8080
  MAX_PARALLEL  claude/codex processes at once      default 8

Run `python server.py --selftest` to check the JSON extraction.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
PORT = int(os.environ.get("PORT", "8765"))
CLAUDE_MODEL = os.environ.get("CLAUDE_MODEL", "haiku")
CODEX_MODEL = os.environ.get("CODEX_MODEL", "")
LLAMA_URL = os.environ.get("LLAMA_URL", "http://127.0.0.1:8080").rstrip("/")
TIMEOUT = 180
MAX_PROMPT = 20000
SYSTEM_PROMPT = ("You write dialogue and coaching for an English speaking-practice app used by Singaporeans. "
                 "Play the character described, follow the instructions exactly, and reply with only the requested "
                 "JSON object: no code fences, no notes.")
# Caps how many claude/codex processes run at once, so a burst of requests can't swamp the PC.
CLI_SLOTS = threading.Semaphore(int(os.environ.get("MAX_PARALLEL", "8")))
# Partner photos: put uk.jpg / us.jpg (or .png / .webp) in the partners folder.
PHOTO_TYPES = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}


class BackendError(Exception):
    pass


def find_cmd(name, *fallbacks):
    path = os.environ.get(name.upper() + "_CMD") or shutil.which(name)
    if path:
        return path
    return next((str(f) for f in fallbacks if Path(f).is_file()), None)


def claude_cmd():
    home = Path.home() / ".local" / "bin"
    return find_cmd("claude", home / "claude.exe", home / "claude")


def codex_cmd():
    return find_cmd("codex")


def llama_ok():
    try:
        with urllib.request.urlopen(LLAMA_URL + "/health", timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


def run(args, prompt, cwd):
    try:
        with CLI_SLOTS:
            r = subprocess.run(args, input=prompt, capture_output=True, text=True, encoding="utf-8",
                               errors="replace", cwd=cwd, timeout=TIMEOUT)
    except subprocess.TimeoutExpired:
        raise BackendError(f"{Path(args[0]).stem} took longer than {TIMEOUT} s.")
    if r.returncode:
        detail = (r.stderr or r.stdout).strip()[-400:]
        raise BackendError(f"{Path(args[0]).stem} exited with code {r.returncode}: {detail}")
    return r.stdout


def ask_claude(prompt):
    cmd = claude_cmd()
    if not cmd:
        raise BackendError("Claude CLI not found. Install Claude Code or set CLAUDE_CMD.")
    # Neutral temp cwd so no project CLAUDE.md is loaded; tools off so it only writes text.
    with tempfile.TemporaryDirectory() as tmp:
        # Our own system prompt replaces Claude Code's coding-assistant one, which made it refuse roleplay.
        return run([cmd, "-p", "--output-format", "text", "--tools", "", "--no-session-persistence",
                    "--model", CLAUDE_MODEL, "--system-prompt", SYSTEM_PROMPT], prompt, tmp)


def ask_codex(prompt):
    cmd = codex_cmd()
    if not cmd:
        raise BackendError("Codex CLI not found. Install it (npm i -g @openai/codex) or set CODEX_CMD.")
    with tempfile.TemporaryDirectory() as tmp:
        last = Path(tmp) / "last.txt"
        args = [cmd, "exec", "--skip-git-repo-check", "--sandbox", "read-only", "--color", "never",
                "--output-last-message", str(last)]
        if CODEX_MODEL:
            args += ["-m", CODEX_MODEL]
        out = run(args + ["-"], prompt, tmp)  # "-" = read the prompt from stdin
        return last.read_text(encoding="utf-8") if last.is_file() else out


def ask_llama(prompt):
    body = json.dumps({"messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": prompt}],
                       "temperature": 0.7}).encode()
    req = urllib.request.Request(LLAMA_URL + "/v1/chat/completions", body, {"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            data = json.load(r)
    except urllib.error.URLError as e:
        raise BackendError(f"Can't reach llama.cpp at {LLAMA_URL}. Start llama-server first. ({e.reason})")
    try:
        return data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        raise BackendError("llama.cpp sent an unexpected response.")


BACKENDS = {"claude": ask_claude, "codex": ask_codex, "llama": ask_llama}


def extract_json(text):
    """Pull one JSON value out of a model reply: whole text, a ``` fence, or first {..} span."""
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()  # reasoning models on llama.cpp
    candidates = [text]
    fence = re.search(r"```(?:json)?\s*(.*?)```", text, re.S)
    if fence:
        candidates.append(fence.group(1))
    start, end = text.find("{"), text.rfind("}")
    if 0 <= start < end:
        candidates.append(text[start:end + 1])
    for c in candidates:
        try:
            return json.loads(c)
        except ValueError:
            pass
    raise ValueError("no JSON in reply")


class Handler(BaseHTTPRequestHandler):
    def _local(self):
        # Only answer requests addressed to this machine (blocks DNS-rebinding pages).
        return self.headers.get("Host", "").rsplit(":", 1)[0] in ("localhost", "127.0.0.1")

    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _send_range(self, data, ctype):
        # Browsers fetch video in byte ranges; without this, looping and seeking stall.
        m = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
        if not m or (not m.group(1) and not m.group(2)):
            self.send_response(200); start, end = 0, len(data) - 1
        else:
            if m.group(1):
                start, end = int(m.group(1)), int(m.group(2) or len(data) - 1)
            else:  # suffix range: last N bytes
                start, end = max(0, len(data) - int(m.group(2))), len(data) - 1
            end = min(end, len(data) - 1)
            if start > end:
                self.send_response(416); self.send_header("Content-Range", f"bytes */{len(data)}"); self.end_headers(); return
            self.send_response(206); self.send_header("Content-Range", f"bytes {start}-{end}/{len(data)}")
        self.send_header("Content-Type", ctype); self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1)); self.end_headers()
        self.wfile.write(data[start:end + 1])

    def do_GET(self):
        if not self._local():
            return self._send(403, {"error": "forbidden"})
        if self.path in ("/", "/index.html"):
            return self._send(200, (HERE / "index.html").read_bytes(), "text/html; charset=utf-8")
        parts = self.path.split("?")[0].split("/")
        if len(parts) == 4 and parts[1] == "partner-video":
            f = HERE / "partners" / f"{parts[2]}-{parts[3]}.mp4"
            if parts[2] in ("uk", "us") and parts[3] in ("listen", "talk") and f.is_file():
                return self._send_range(f.read_bytes(), "video/mp4")
            return self._send(404, {"error": "no video"})
        if self.path.split("?")[0] in ("/partner-photo/uk", "/partner-photo/us"):
            key = self.path.split("?")[0].rsplit("/", 1)[1]
            for ext, ctype in PHOTO_TYPES.items():
                f = HERE / "partners" / f"{key}{ext}"
                if f.is_file():
                    return self._send(200, f.read_bytes(), ctype)
            return self._send(404, {"error": "no photo"})
        if self.path == "/api/backends":
            return self._send(200, {"claude": bool(claude_cmd()), "codex": bool(codex_cmd()),
                                    "llama": llama_ok(), "llamaUrl": LLAMA_URL, "claudeModel": CLAUDE_MODEL})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        # JSON content type forces a CORS preflight, which we never answer, so other sites can't call this.
        if not self._local() or self.path != "/api/ask" or \
                not self.headers.get("Content-Type", "").startswith("application/json"):
            return self._send(403, {"error": "forbidden"})
        try:
            req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
            backend, prompt = BACKENDS[req["backend"]], str(req["prompt"])[:MAX_PROMPT]
        except (ValueError, KeyError, TypeError):
            return self._send(400, {"error": "Bad request."})
        raw = ""
        try:
            raw = backend(prompt)
            try:
                data = extract_json(raw)
            except ValueError:  # one retry: replies are occasionally cut off or wrapped in prose
                raw = backend(prompt)
                data = extract_json(raw)
            self._send(200, {"data": data})
        except BackendError as e:
            self._send(502, {"error": str(e)})
        except ValueError:
            self._send(502, {"error": "The model's reply wasn't valid JSON. Try again.", "raw": raw[:500]})

    def log_message(self, fmt, *args):
        if self.path.startswith("/api/ask"):
            sys.stderr.write("%s %s\n" % (self.command, fmt % args))


def selftest():
    assert extract_json('{"a": 1}') == {"a": 1}
    assert extract_json('```json\n{"a": 2}\n```') == {"a": 2}
    assert extract_json('Sure! {"a": 3} hope that helps') == {"a": 3}
    assert extract_json('<think>{"x": 0} hmm</think>{"a": 4}') == {"a": 4}
    try:
        extract_json("no json here")
        raise AssertionError("should have failed")
    except ValueError:
        pass
    print("selftest ok")


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        selftest()
        sys.exit()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    url = f"http://localhost:{PORT}"
    print(f"No Ragrets running at {url}  (Ctrl+C to stop)")
    print(f"  Claude CLI: {claude_cmd() or 'not found'}  model={CLAUDE_MODEL}")
    print(f"  Codex CLI:  {codex_cmd() or 'not found'}")
    print(f"  llama.cpp:  {LLAMA_URL} ({'up' if llama_ok() else 'not running'})")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.5, webbrowser.open, [url]).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
