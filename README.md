# No Ragrets

**Practise sounding natural to British and American ears, on a FaceTime-style video call.**

You talk the way you normally do, Singlish and all. When a phrase would sound odd to a Londoner or a Texan, a tip drops in like an iPhone notification: how a native speaker would say it, and why. Say it again the natural way, and the call carries on.

<p align="center">
  <img src="docs/screenshots/start.jpg" width="210" alt="Start screen: choose Oliver (UK) or Jake (US), a topic and the AI engine">
  <img src="docs/screenshots/call.jpg" width="210" alt="Oliver on a video call, with his line captioned on screen">
  <img src="docs/screenshots/tip.jpg" width="210" alt="A coaching tip: shiok becomes great, the particles one leh are dropped, can tahan or not becomes can you manage it">
  <img src="docs/screenshots/chat.jpg" width="210" alt="The chat sheet with the conversation and the tip">
</p>

## How a call works

1. **Pick who to call.** Oliver from London or Jake from Austin, a topic (or **Random**, where they pick a reason to call), and which AI runs the conversation.
2. **It rings.** Your camera fills the screen and you hear a UK or US ringback tone. He picks up after a few seconds.
3. **Talk.** Press **talk** (or Space), say what you'd normally say, and press **done**. Or type in **chat**.
4. **Get a tip, if you need one.** For example, *"Wah dog very shiok one leh! But you must walk him every day, can tahan or not?"* becomes *"Wow, the dog is really great! But you must walk him every day, can you manage it?"* Tap **Why?** for a short reason behind each change, or **Hear it** to hear it said.
5. **Say it again.** Your new attempt is judged only on the points flagged. Pass it, or **Skip**, and he replies to what you meant.

Already natural? You get a quiet ✓ and the conversation just continues. Change the subject while a tip is open and it's treated as your next line.

### What the coach looks for

- Singlish particles and words: *lah, leh, lor, meh, hor, sia, shiok, sian, jialat, paiseh, chope, makan*…
- Singlish constructions: *can or not, got* meaning *have*, *is it* tags, *eat already*, *open the light*, dropped subjects and articles
- Real grammar mistakes

It leaves standard English alone (*cannot*, *I will*, *mum*), keeps your meaning, names and tone, and doesn't rename Singapore things (*chicken rice*, *MRT*, *hawker centre*).

## Run it

You need Windows, Python 3, Chrome or Edge, and one AI engine:

| Engine | What to install |
|---|---|
| **Claude** | The [Claude Code](https://claude.com/claude-code) CLI, signed in |
| **Codex** | The OpenAI Codex CLI (`npm i -g @openai/codex`), signed in |
| **llama.cpp** | A running `llama-server` with a chat model, on `http://127.0.0.1:8080` |

Then double-click **`start.bat`**. It starts the app on http://localhost:8765 and opens your browser. The start screen shows a green dot next to each engine that's ready.

Allow the microphone and camera when the browser asks. Talking and the partner's voice use the browser's built-in speech features, so use Chrome or Edge. You can always type instead.

## Make the partner look real

Out of the box, the partner is a grey circle with their initial. For a proper video call, add short looping clips to the `partners` folder:

| File | What it shows |
|---|---|
| `uk-listen.mp4`, `us-listen.mp4` | Oliver / Jake listening: nodding, blinking, mouth mostly closed |
| `uk-talk.mp4`, `us-talk.mp4` | Oliver / Jake talking to the camera |
| `uk.jpg`, `us.jpg` | A still for the contact avatar (`.png` and `.webp` work too) |

The listening loop plays while you speak, and the app cross-fades to the talking loop while he speaks. Portrait clips around 540x960, 6–12 seconds, H.264 with no audio work well. [Pexels](https://www.pexels.com/search/videos/man%20video%20call/) has free stock footage. The screenshots use "A Man in a Video Call" by MART PRODUCTION and "Man in Front of a Laptop" by Katrin Bolovtsova.

No clips? A picture still works: add the `.jpg`s, or pick one in the app with **Photo › Choose…**.

Everything in `partners` except its README is ignored by git, so your clips and photos stay on your PC.

## Screens

The app is shaped like an iPhone 3GS in a normal browser window, becomes an original iPad on a large screen, and goes full screen on a real phone.

<p align="center">
  <img src="docs/screenshots/ipad.jpg" width="330" alt="The start screen inside an iPad frame on a large monitor">
</p>

## Settings

Set these as environment variables before running `start.bat` (all optional):

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8765` | Port for the app |
| `CLAUDE_MODEL` | `haiku` | Model for the Claude CLI. `sonnet` coaches better but is slower. |
| `CLAUDE_CMD` / `CODEX_CMD` | Found on PATH (Claude also checks `~\.local\bin`) | Path to the CLI if it isn't found |
| `CODEX_MODEL` | Codex's default | Model for the Codex CLI |
| `LLAMA_URL` | `http://127.0.0.1:8080` | Where `llama-server` is listening |
| `MAX_PARALLEL` | `8` | Most CLI processes running at once |

## Good to know

- **Replies take a while with the CLIs.** Each coaching turn starts the CLI afresh, so expect roughly 20–60 seconds on Haiku. He picks up quickly because his opening line is prepared while you're on the start screen. That means the app makes an AI call while you sit there, even if you don't ring.
- **The lips don't match the words.** The partner is a talking loop, not lip-synced video.
- **Local only.** The server listens on `127.0.0.1`, only answers requests addressed to `localhost`, and other websites can't send it prompts.

## How it's built

| File | What it does |
|---|---|
| `start.bat` | Starts the server with Python and opens your browser |
| `server.py` | Python standard library only. Serves the page and the partner media, and passes prompts to the chosen engine. |
| `index.html` | The whole app: call screen, coaching flow and prompts, in one page with no build step |
| `uat/uat.mjs` | Drives a full call from the command line using the page's own prompts |

## Testing

```
python server.py --selftest
```

checks the parser that pulls JSON out of model replies.

`uat/uat.mjs` runs a call without a browser, for scripted testing. Start the app first:

```
node uat/uat.mjs start demo uk random
node uat/uat.mjs say demo "eh the meeting shift to Thursday already, you can make it or not?"
node uat/uat.mjs say demo "The meeting's been moved to Thursday. Can you make it?"
node uat/uat.mjs skip demo
```

Each step prints JSON: the tip, the partner's reply, and how long it took. The coaching rules were tuned with this driver: 50 simulated Singaporean users ran real calls through it, and their findings fixed false flags, meaning drift and unfair practice grading.
