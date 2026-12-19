# JUWEL Face v1 (retired)

The first consumer chat face of JUWEL (2026, "Chief of Life"): a single conversation with a composer, history and memory sheets, push-to-talk voice input, a first-run greeting, an onboarding card, a canvas panel and a metered upgrade prompt. It is plain HTML, CSS and JavaScript with no build step.

**Status: retired.** Later JUWEL front ends replaced this face. It is published as-is for reference. It is not maintained, and issues and pull requests may not be answered.

## Run it (UI only)

This release contains the front end only, with no simulated driver. The page loads with its greeting, starters, sheets and canvas, and marks itself **Offline** ("The conversation couldn't connect."), because there is no server to talk to.

The server is not included. These are the routes the page calls:

| Route | Used for |
|---|---|
| `GET /api/face-session` | Session and turn-meter state |
| `POST /api/face-chat` | Sending a message and streaming the reply |
| `/api/face-memory` | The memory sheet |
| `POST /api/face-voice/stt`, `POST /api/face-voice/tts` | Push-to-talk transcription and spoken replies |
| `GET /api/sessions`, `GET /api/sessions?action=get&id=…` | Conversation history |
| `POST /api/checkout?plan=…&return=…`, `GET /api/checkout?session_id=…` | Starting an upgrade and checking its result |
| `POST /api/billing-portal?return=…` | Managing a subscription |
| `GET /api/auth?action=logout` | Signing out |
| `GET /api/apps/<app>/oauth/start`, `GET /api/apps/<app>/grant`, `POST /api/apps/<app>/revoke` | Connecting, verifying and disconnecting apps |

```sh
python3 -m http.server 8000     # from the repository root
# open http://localhost:8000/face/
```

The page references its assets under `/face/`, so serve the repository root rather than the `face/` folder. The favicons under `/assets/crystal/` are not included.

## What was removed for this release

- The analytics snippet and its project key at the top of `face/app.js`. The remaining `window.posthog?.capture?.()` calls do nothing without it.
- An internal build script that re-copied the face from a private source tree.
- Internal deployment notes.

## Files

| File | What it does |
|---|---|
| `face/index.html` | The shell document |
| `face/app.js`, `face/app.css` | Conversation, composer, history, streaming reply rendering |
| `face/sheets.js`, `face/sheets.css` | Memory, settings, upgrade and account sheets |
| `face/voice.js`, `face/voice.css` | Push-to-talk: record, transcribe into the composer (never auto-send), and play spoken replies |
| `face/canvas.js`, `face/canvas.css` | The side canvas panel |
| `face/meter.js`, `face/meter.css` | Free-reply meter and the upgrade gate |
| `face/first-run.js`, `face/onboarding.js` | First-run greeting and onboarding card |
| `face/apps-connect.js` | The "connect your apps" sheet |
| `face/markdown.js` | A small, safe Markdown renderer for replies |
| `face/juwel-identity.*`, `face/motion.css` | The animated identity mark and motion rules |

## License

MIT. See `LICENSE`.
