// UAT driver: runs a No Ragrets conversation against the local server using the page's own prompt code.
// Usage:
//   node uat.mjs start <session> <uk|us> <random|smalltalk|cafe|client|interview|weekend>
//   node uat.mjs say <session> "<what the learner says>"   (a practice attempt if a tip is pending)
//   node uat.mjs skip <session>                              (skip a pending tip; partner replies)
// Needs the server running (start.bat). State lives in sessions/<session>.json.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const API = process.env.NR_URL || "http://localhost:8765";
const [cmd, session, ...rest] = process.argv.slice(2);
if (!cmd || !session) { console.error("usage: node uat.mjs start|say|skip <session> ..."); process.exit(2); }
const stateFile = path.join(HERE, "sessions", session.replace(/[^\w-]/g, "_") + ".json");

// Load the page script with an inert DOM so its prompt functions run exactly as in the browser.
const html = fs.readFileSync(path.join(HERE, "..", "index.html"), "utf8");
const src = html.split("<script>")[1].split("</script>")[0];
const fake = new Proxy(function () {}, {
  get: (_, k) => (k === Symbol.toPrimitive ? () => "" : k === "then" || typeof k === "symbol" ? undefined : fake),
  set: () => true,
  apply: () => fake,
});
const mem = new Map();
const ctx = vm.createContext({
  document: { getElementById: () => fake, createElement: () => fake, querySelectorAll: () => [], addEventListener() {} },
  localStorage: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) },
  fetch: () => Promise.reject(new Error("offline")), setInterval() {}, setTimeout() {}, clearInterval() {},
  console, JSON, Math, Date, Object, Array, String, Number, Promise, Error,
});
ctx.window = ctx;
vm.runInContext(src, ctx);
const run = (code) => vm.runInContext(code, ctx);

async function ask(prompt) {
  const t = Date.now();
  try {
    const res = await fetch(API + "/api/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ backend: process.env.NR_BACKEND || "claude", prompt }) });
    const body = await res.json();
    return { ok: res.ok, data: body.data || {}, error: body.error, raw: body.raw, seconds: +((Date.now() - t) / 1000).toFixed(1) };
  } catch (e) {
    return { ok: false, error: `Can't reach the app at ${API} (${e.message}). Is start.bat running?`, seconds: +((Date.now() - t) / 1000).toFixed(1) };
  }
}
const load = () => {
  if (!fs.existsSync(stateFile)) { console.log(JSON.stringify({ error: `No call named ${session}. Run: node uat.mjs start ${session} <uk|us> <topic>` })); process.exit(1); }
  return JSON.parse(fs.readFileSync(stateFile, "utf8"));
};
const save = (s) => { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s, null, 1)); };
const restore = (s) => {
  ctx.__s = s;
  run(`partnerKey = __s.partner; scenarioKey = __s.topic; activeScenario = __s.activeScenario; transcript = __s.transcript;`);
};
const out = (o) => console.log(JSON.stringify(o, null, 1));

if (cmd === "start") {
  const [partner, topic = "random"] = rest;
  if (!["uk", "us"].includes(partner) || !["random", "smalltalk", "cafe", "client", "interview", "weekend"].includes(topic)) {
    out({ error: "usage: node uat.mjs start <session> <uk|us> <random|smalltalk|cafe|client|interview|weekend>" }); process.exit(2);
  }
  const s = { partner, topic, activeScenario: "", transcript: [], pending: null };
  restore(s);
  const r = await ask(run("openerPrompt()"));
  if (!r.ok) { out({ step: "start", error: r.error, raw: r.raw, seconds: r.seconds }); process.exit(1); }
  s.activeScenario = String(r.data.scenario || run("SCENARIOS[scenarioKey][1]") || "A casual catch-up");
  s.transcript.push({ who: "them", text: String(r.data.reply || "Hi! Can you hear me okay?") });
  save(s);
  out({ step: "start", partner: run("P().name"), scenario: s.activeScenario, partnerSays: r.data.reply, seconds: r.seconds });
} else if (cmd === "say") {
  const s = load(); restore(s);
  const text = rest.join(" ").trim();
  if (!text) { out({ error: "Nothing to say. Usage: node uat.mjs say <session> \"<message>\"" }); process.exit(2); }
  let dropped = null;
  if (s.pending) {
    ctx.__c = s.pending; ctx.__a = text;
    const r = await ask(run("practicePrompt(__c, __a)"));
    if (!r.ok) { out({ step: "practise", error: r.error, raw: r.raw, seconds: r.seconds }); process.exit(1); }
    if (r.data.new_turn) {
      // Same as the page: a new topic while a tip is open drops the tip and is coached as the next line.
      s.pending = null; dropped = { tip_dropped: true, practise_seconds: r.seconds };
    } else {
      const result = { step: "practise", attempt: text, pass: !!r.data.pass, feedback: r.data.feedback, seconds: r.seconds };
      if (r.data.pass) { s.transcript.push({ who: "them", text: s.pending.reply }); result.partnerSays = s.pending.reply; s.pending = null; }
      else result.next = "Try again with `say`, or `skip` to carry on.";
      save(s); out(result); process.exit(0);
    }
  }
  restore(s); ctx.__t = text;
  const r = await ask(run("coachPrompt(__t)"));
  if (!r.ok) { out({ step: "coach", error: r.error, raw: r.raw, seconds: r.seconds }); process.exit(1); }
  s.transcript.push({ who: "you", text });
  const d = r.data, reply = String(d.reply || "").trim() || "Sorry, could you say that again?";
  const pointers = Array.isArray(d.pointers) ? d.pointers.filter((x) => x && x.said) : [];
  const better = String(d.better || "").trim() || text;
  const result = { step: "coach", ...dropped, you: text, natural: !!d.natural, better, pointers, seconds: r.seconds };
  if (d.natural || !pointers.length) { s.transcript.push({ who: "them", text: reply }); result.partnerSays = reply; }
  else { s.pending = { original: text, better, pointers, reply }; result.next = "Tip shown. Practise with `say`, or `skip`."; }
  save(s); out(result);
} else if (cmd === "skip") {
  const s = load();
  if (!s.pending) { out({ step: "skip", note: "nothing pending" }); process.exit(0); }
  s.transcript.push({ who: "them", text: s.pending.reply });
  const reply = s.pending.reply; s.pending = null; save(s);
  out({ step: "skip", partnerSays: reply, seconds: 0 });
} else { console.error("unknown command " + cmd); process.exit(2); }
