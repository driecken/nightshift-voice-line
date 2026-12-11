# Night Shift Voice Line

**A voice line for the people who work while the world sleeps.**

Call a phone number, and an AI host greets you into a channel —
*Ames at 2am*, *Truckers on I-80*, *Nurses on break*. Listen to voice
notes from other night workers, leave your own, switch channels — all
hands-free, no app, no screen, no typing. Built for delivery drivers,
truckers, nurses, and warehouse crews who can't scroll at 2 a.m.

Companion to the Night Shift iOS app (in TestFlight). Built for the
[Twilio Voice AI Hackathon](https://twilio.devpost.com/) (Track 1: The
Voice AI Agent), deadline January 25, 2027.

## How judges can test

1. Call the project phone number (listed in the Devpost submission).
2. The host, **Nocturne**, greets you in *Ames at 2am*.
3. Say **"listen"** (or press **1**) to hear the latest notes.
4. Say **"leave a note"** (or press **2**), speak after the beep, press
   **#** when done. Your note is saved and the host reconnects you.
5. Say **"switch to the nurses"** (or press **3**) to change channels.
6. Just talk — the host chats back. Interrupt anytime; it stops and listens.

## Architecture

```
Caller ──► Twilio number ──► POST /twiml
                               │  TwiML: <Connect action="/connect-action">
                               │           <ConversationRelay url="wss://…/ws">
                               ▼
                     Conversation Relay (STT · TTS · turn-taking · barge-in)
                               │  WebSocket JSON messages
                               ▼
                     Cloudflare Worker ──► Durable Object (one per call)
                               │                ├─ intent router (listen/record/switch)
                               │                ├─ Gemini streaming host replies
                               │                └─ play recorded notes / TTS transcripts
                               ▼
                     KV: voice-note metadata per channel

Leave a note:  host sends {"type":"end","handoffData":…}
             → Twilio POSTs /connect-action → TwiML <Record>
             → caller records → POST /record-complete saves note to KV
             → TwiML reconnects caller to the same Durable Object
             → /transcription later fills in the note's transcript
```

- **Twilio Conversation Relay** owns the voice pipeline: speech-to-text,
  text-to-speech, turn detection, and interruption. The backend only
  exchanges JSON text messages over one WebSocket per call.
- **Cloudflare Workers + Durable Objects**: one DO instance per call
  (keyed by Twilio `CallSid`), using the WebSocket Hibernation API.
  Session state persists in DO storage, so the conversation survives
  the record-a-note handoff and reconnect. Always-on, no cold-start
  sleep when judges call.
- **Google Gemini** (Flash) is the host's brain, streamed token-by-token
  into TTS for low latency. Deterministic intents (listen / record /
  switch / help / goodbye, plus DTMF 1/2/3/0) are routed in code first,
  so core actions never depend on an LLM parsing them correctly.
- **KV** stores note metadata per channel (caller label, transcript,
  audio URL, timestamp). Recorded audio stays on Twilio; playback goes
  through the Worker's `/audio/:id` proxy because Conversation Relay's
  `play` message can't send the basic-auth credentials Twilio recording
  URLs may require.

### How note recording works

Conversation Relay has no "record the caller" message, so we use the
documented handoff path:

1. The Durable Object sends `{"type":"end","handoffData":"{\"action\":\"record-note\",…}"}`.
2. Twilio POSTs the `<Connect action>` URL (`/connect-action`), which
   returns TwiML with `<Say>` instructions and `<Record maxLength="60"
   finishOnKey="#" transcribe="true" …>`.
3. When recording finishes, Twilio POSTs `/record-complete` with
   `RecordingUrl`/`RecordingSid`/`RecordingDuration`. We save the note
   to KV and return TwiML reconnecting the caller to Conversation Relay
   (same Durable Object, thanks to the `CallSid` in the WebSocket URL).
4. Twilio's transcription arrives separately at `/transcription` and is
   attached to the note; `/recording-status` refreshes duration/URL.

Tradeoff: the caller briefly leaves the AI conversation for the
`<Record>` prompt (a standard TwiML voice reads the instructions), then
rejoins the host. In exchange, notes are real caller audio played back
verbatim via the `play` message — the whole point of a voice line.
Seed notes ship transcript-only and are read aloud by TTS until replaced
with recorded audio.

## Setup

Prerequisites: Node 18+, a Cloudflare account, a Twilio account with
Conversation Relay enabled (not available on trial accounts — upgrade or
use the hackathon promo code), and a Google AI Studio API key.

```bash
npm install

# 1. Create the KV namespace and paste the returned ids into wrangler.toml
npx wrangler kv namespace create NOTES

# 2. Set secrets (never commit real values)
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put TWILIO_AUTH_TOKEN
npx wrangler secret put TWILIO_ACCOUNT_SID
npx wrangler secret put ADMIN_TOKEN

# 3. Deploy
npm run deploy

# 4. (Optional) seed sample notes into KV — the Worker also falls back
#    to the bundled seeds when KV is empty
ADMIN_TOKEN=... npm run seed -- https://nightshift-voice-line.<your-subdomain>.workers.dev
```

Then in the [Twilio Console](https://console.twilio.com), buy/configure a
voice number and set its **Voice webhook** to:

```
POST https://nightshift-voice-line.<your-subdomain>.workers.dev/twiml
```

Call the number. That's it.

### Local development

```bash
cp .dev.vars.example .dev.vars   # fill in local values
npm run dev                      # wrangler dev
npm run typecheck
```

Expose the dev server with a tunnel (e.g. `cloudflared tunnel`) and point
a Twilio number's webhook at the tunnel's `/twiml` to test real calls.
Keep `VALIDATE_TWILIO_SIGNATURE=false` locally; turn it on in production
(`wrangler.toml` `[vars]`) once `TWILIO_AUTH_TOKEN` is set.

## Configuration

| Name | Kind | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | secret | Host LLM. Without it, the host uses canned lines and the call flow still works. |
| `TWILIO_AUTH_TOKEN` | secret | `X-Twilio-Signature` validation + recording audio proxy auth. |
| `TWILIO_ACCOUNT_SID` | secret | Recording audio proxy basic auth (with auth token). |
| `ADMIN_TOKEN` | secret | Guards `POST /admin/seed`. |
| `GEMINI_MODEL` | var | Default `gemini-2.5-flash`. |
| `VALIDATE_TWILIO_SIGNATURE` | var | `"true"` enforces Twilio signature checks on webhooks + WebSocket handshake. |
| `TTS_PROVIDER` / `TTS_VOICE` | var | Conversation Relay TTS (default ElevenLabs, provider-default voice). |
| `TRANSCRIPTION_PROVIDER` | var | Conversation Relay STT (default Deepgram). |
| `PUBLIC_BASE_URL` | var | Set behind a custom domain/proxy so generated URLs and signature checks use the public origin. |

Bindings: `CALL_SESSION` (Durable Object), `NOTES` (KV) — see
`wrangler.toml`.

## Project layout

```
src/index.ts          Worker router: webhooks, record flow, audio proxy, seed
src/call-session.ts   Durable Object: Conversation Relay protocol + call logic
src/gemini.ts         Host persona + Gemini streaming client
src/intents.ts        Deterministic intent routing + caller-name capture
src/notes.ts          KV voice-note store (+ bundled seed fallback)
src/channels.ts       Channels, aliases, host name
src/twiml.ts          TwiML builders (connect / record / hangup)
src/twilio-signature.ts  X-Twilio-Signature validation (WebCrypto HMAC-SHA1)
seed/seed-notes.json  Sample notes so no channel is ever empty
scripts/seed.mjs      Push seed notes into KV via /admin/seed
PLAN.md               Hackathon plan, research findings, constraints
```

## Known limitations / next steps

- KV note lists are last-writer-wins per channel; two notes landing in
  the same instant could drop one. Fine at hackathon scale; a Durable
  Object per channel would serialize writes.
- No moderation yet. Before a public launch: profanity/abuse filtering
  on transcripts, rate limits per caller, and a report/block flow
  (the iOS app already has report/block).
- Seed notes are transcript-only (TTS playback). Recording real seed
  audio would make first impressions warmer.
- Connect the phone line and the iOS app so notes sync both ways.

## License

MIT — see [LICENSE](LICENSE).
