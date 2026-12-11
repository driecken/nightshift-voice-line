# Night Shift Voice Line — Twilio Voice AI Hackathon Plan

**Hackathon:** Twilio Voice AI Hackathon (Devpost), deadline **Jan 25, 2027, 5:00 PM PT**
**Track:** Track 1 — The Voice AI Agent ($7,500 / $3,000; honorable mentions $1,500)
**Submission draft:** Devpost submission 1345554 (Dana filling form; tagline + story drafted Dec 11)

## Concept

Call a Twilio number, an AI host greets you into a Night Shift channel
("Ames at 2am", "Truckers on I-80", "Nurses on break"). Listen to recent
voice notes from other night workers, leave your own — completely hands-free,
no app, no screen, no typing. Companion to the Night Shift iOS app
(in TestFlight).

## Architecture (proposed)

```
Caller → Twilio number → voice webhook (TwiML)
       → <Connect><ConversationRelay> → WebSocket backend
       → LLM (host persona + channel logic)
       → voice notes store (transcripts + audio)
```

- **Twilio Conversation Relay** for STT/TTS/turn-taking (hackathon-recommended).
- **Backend:** small WebSocket server. Candidates: Cloudflare Workers
  (Dana already runs fika-sms worker there) or a small Node host.
  Pending research on Workers WebSocket fit.
- **LLM:** bring-your-own (OpenAI / Anthropic / Gemini starter kits exist).
  Needs Dana's API key + choice.
- **Voice notes:** store caller notes as audio + transcript; playback to
  later callers (check whether Conversation Relay can play audio files or
  TTS-only — research pending). Seed each channel with a few notes so
  judges never hear an empty channel.

## Required submission items

1. Working voice agent on Twilio (Conversation Relay / Agent Connect /
   Media Streams / Elastic SIP)
2. Text description (drafted)
3. **Public** GitHub repo with open-source license visible (not created yet —
   needs Dana's OK to make code public)
4. **Public** YouTube demo < 3 min, live call working in first 10–15 sec
5. Phone number judges can dial (no Twilio number purchased yet)

## Research findings (Dec 11, 2026)

- **Conversation Relay can play pre-recorded audio** (`{"type":"play","source":"https://…/note.mp3"}`),
  so recorded voice notes play back verbatim, mixed with TTS host speech.
  Docs: twilio.com/docs/voice/conversationrelay/websocket-messages
- **Not available on trial accounts.** Upgrade (add funds) unlocks it.
  Dana's account has $20 balance — may already be upgraded; verify in Console.
- **$25 promo code:** request via form on Devpost Resources tab by
  **Jan 22, 2027 12:00 pm PT**; first-come; **no fulfillment Dec 23–Jan 4**,
  so request before Dec 23. Existing accounts allowed. Covers ~300 call-minutes.
- **Costs:** number $1.15/mo; inbound $0.0085/min; Conversation Relay
  $0.07/min → ~$0.0785/min all-in Twilio-side. LLM + hosting separate.
- **Starter kits:** OpenAI Node (github.com/robinske/cr-demo),
  Anthropic Node (github.com/pkamp3/cr-anthropic-demo),
  Gemini Python (github.com/rishabkumar7/twilio-cr-gemini-python).
  All assume local server + ngrok; port needed for Workers.
- **Hosting:** Cloudflare Workers + Durable Objects proven in this hackathon
  (Alibi Line entry); free tier, always-on for judges, no cold-start sleep.
  One DO per call for WebSocket + state. Preferred path.
- Judging: implementation, design (natural call feel), impact, innovation,
  presentation. Testing access must stay free until Feb 16, 2027.

## Known constraints

- Twilio account: driecken@gmail.com, $20 balance (Dec 8), no number yet.
  Trial status unconfirmed; Conversation Relay reportedly unavailable on
  trial — hackathon $25 promo code request by Jan 22 (research pending).
- Dana said Dec 11: no money for fees right now, free ones only. Flag any
  spend (number purchase, LLM usage) before committing; existing $20
  Twilio balance may cover the number + test calls.
- Project must be new or significantly changed after Dec 1, 2026 —
  Night Shift app started Dec 10, voice line is new. OK.

## Build steps

1. Research Conversation Relay requirements/costs/starter kits (in progress).
2. Check Twilio account status (trial vs paid, balance) in Console.
3. Request hackathon promo code if needed.
4. Scaffold backend from starter kit; host persona + channel flow.
5. Buy/configure Twilio number (Dana approves spend first), point webhook.
6. Seed channels; test calls end to end.
7. Public GitHub repo + license (Dana approves public).
8. Record public demo video < 3 min showing a live call.
9. Complete Devpost submission before Jan 25, 2027.

## Decisions needed from Dana

- LLM provider + API key (OpenAI / Anthropic / Gemini)
- OK to make the code repo public (required by hackathon)
- OK to buy a Twilio number from the existing $20 balance (~$1.15/mo + usage)
- Host voice/persona preferences (name, tone)
