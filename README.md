# Healthcare Website / Patient Assistant

Modern, audio-first healthcare assistant with:

- Voice-first conversation (Deepgram STT) and doctor-style concise responses (Anthropic Claude)
- SOS via Twilio (SMS/Call), with history and UI controls
- Reminders (in-memory) with add/remove
- Best Suggestion: concise 3–5 bullets with a closing question
- Calendar demo (single-file) at `public/healthcare-demo.html` (client-side ICS generator)

## Quick Start

1. Install deps
```bash
npm install
```

2. Configure environment (.env)
```bash
PORT=3000
DEEPGRAM_API_KEY=...
ANTHROPIC_API_KEY=...
TWILIO_ACCOUNT_SID=...
TWILIO_AUTH_TOKEN=...
TWILIO_FROM=+1...
TWILIO_TO=+1...
```

3. Run
```bash
npm start
```

App: http://localhost:3000

Health: http://localhost:3000/api/health

## Endpoints
- `POST /api/transcribe` — Deepgram proxy
- `POST /api/claude` — Main LLM response (doctor persona)
- `POST /api/claude/best` — Concise best action plan
- `POST /api/sos` — Twilio SMS/Call (records history)
- `GET  /api/sos/history` — SOS history (in memory)
- `GET  /api/reminders` — List reminders
- `POST /api/reminders` — Add reminder `{ text, when? }`
- `DELETE /api/reminders/:id` — Remove reminder
- `GET  /api/health` — Flags for configured APIs

## Security
- `.env` is gitignored. Do not commit secrets.
- Rotate any keys that were previously hardcoded.

## Demo UI
- Main app: `public/index.html`
- Healthcare demo: `public/healthcare-demo.html`



