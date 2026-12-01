# No Ragrets

Practise speaking English the way people in the UK or the US do, on a FaceTime-style video call.

You talk the way you normally would, Singlish and all. When something would sound odd to a British or American ear, a tip drops in showing how a native speaker would say it, and why. Say it again the natural way (or skip), and the call carries on.

## Run it

1. Install Python 3 and one AI engine:
   - **Claude** – the Claude Code CLI (`claude`), signed in
   - **Codex** – the OpenAI Codex CLI (`codex`), signed in
   - **llama.cpp** – a running `llama-server` (default `http://127.0.0.1:8080`)
2. Double-click `start.bat`. It starts the app on http://localhost:8765 and opens your browser.
3. Pick who to call (Oliver in London or Jake in Austin), a topic (or **Random**, where the AI picks one), and the AI engine. Press the green button.

Use Chrome or Edge: talking and the partner's voice use the browser's built-in speech features. You can also type in the chat.

## Partner video and photos

For a real video call, put two short looping clips per partner in the `partners` folder:

- `uk-listen.mp4` and `uk-talk.mp4` for Oliver
- `us-listen.mp4` and `us-talk.mp4` for Jake

The listening loop plays while you talk; the app fades to the talking loop while the partner speaks. Portrait clips around 540x960, 6–12 seconds, H.264 with no audio work well. Free stock footage from [Pexels](https://www.pexels.com/search/videos/man%20video%20call/) is a good source; the ones used during development were "A Man in a Video Call" by MART PRODUCTION and "Man in Front of a Laptop" by Katrin Bolovtsova.

Without clips, the app shows a still picture: `uk.jpg` and `us.jpg` (`.png` and `.webp` work too), or one picked in the app with **Photo › Choose…**. The pictures are also the contact avatars.

Everything in `partners` except its README is ignored by git, so clips and photos stay on your PC.

## Settings

Set these as environment variables before `start.bat` (all optional):

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8765` | Port for the app |
| `CLAUDE_MODEL` | `haiku` | Model for the Claude CLI (`sonnet` coaches better but is slower) |
| `CLAUDE_CMD` / `CODEX_CMD` | found on PATH (Claude also checks `~\.local\bin`) | Path to the CLI if it isn't found |
| `CODEX_MODEL` | Codex default | Model for the Codex CLI |
| `LLAMA_URL` | `http://127.0.0.1:8080` | Where `llama-server` is listening |
| `MAX_PARALLEL` | `8` | Most CLI processes run at once |

## Testing

- `python server.py --selftest` checks the reply parser.
- `uat/uat.mjs` drives a full call from the command line with the page's own prompts, for scripted user testing:

  ```
  node uat/uat.mjs start demo uk random
  node uat/uat.mjs say demo "eh the meeting shift to Thursday already, you can make it or not?"
  node uat/uat.mjs say demo "The meeting's been moved to Thursday. Can you make it?"
  ```
