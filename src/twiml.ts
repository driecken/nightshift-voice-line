import type { Env } from "./env";
import { HOST_NAME, type Channel } from "./channels";

/** Escape text/attribute values for TwiML. */
export function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Public origin Twilio should call back (PUBLIC_BASE_URL wins if set). */
export function publicBaseUrl(env: Env, request: Request): string {
  if (env.PUBLIC_BASE_URL) return env.PUBLIC_BASE_URL.replace(/\/$/, "");
  const url = new URL(request.url);
  return `${url.protocol}//${url.host}`;
}

export interface ConnectOptions {
  channel: Channel;
  callSid?: string;
  /** Spoken by Twilio the moment the call connects, before the socket. */
  welcomeGreeting: string;
  /** True when reconnecting after recording a note. */
  resumed?: boolean;
  justRecorded?: boolean;
}

/**
 * TwiML that hands the call to Conversation Relay.
 *
 * The <Connect action> URL is where Twilio POSTs when the relay session
 * ends — including when our Durable Object sends an `end` message with
 * handoffData asking to record a note. That callback (see index.ts
 * /connect-action) is the documented handoff path.
 *
 * The WebSocket URL carries the CallSid so the Worker can route to the
 * same Durable Object instance across the record/reconnect cycle.
 */
export function connectRelayTwiml(
  env: Env,
  request: Request,
  opts: ConnectOptions,
): string {
  const base = publicBaseUrl(env, request);
  const wsBase = base.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
  const wsUrl = opts.callSid
    ? `${wsBase}/ws?callSid=${encodeURIComponent(opts.callSid)}`
    : `${wsBase}/ws`;

  const attrs: Record<string, string> = {
    url: wsUrl,
    welcomeGreeting: opts.welcomeGreeting,
    language: "en-US",
    ttsProvider: env.TTS_PROVIDER || "ElevenLabs",
    transcriptionProvider: env.TRANSCRIPTION_PROVIDER || "Deepgram",
    dtmfDetection: "true",
    interruptible: "any",
    ignoreBackchannel: "true",
    hints: "Night Shift,Ames,truckers,nurses,voice note,channel",
  };
  if (env.TTS_VOICE) attrs.voice = env.TTS_VOICE;

  const attrString = Object.entries(attrs)
    .map(([k, v]) => `${k}="${xmlEscape(v)}"`)
    .join("\n        ");

  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${xmlEscape(`${base}/connect-action`)}" method="POST">
    <ConversationRelay
        ${attrString}>
      <Parameter name="channel" value="${xmlEscape(opts.channel.id)}" />
      <Parameter name="resumed" value="${opts.resumed ? "true" : "false"}" />
      <Parameter name="justRecorded" value="${opts.justRecorded ? "true" : "false"}" />
    </ConversationRelay>
  </Connect>
</Response>`;
}

export function welcomeGreeting(channel: Channel): string {
  return (
    `Hey, night owl. Welcome to Night Shift. I'm ${HOST_NAME}, your host. ` +
    `You're in ${channel.name}, with ${channel.vibe}. ` +
    `Say listen to hear tonight's notes, leave a note to add yours, ` +
    `or switch channel to hear who's up elsewhere.`
  );
}

export function resumedGreeting(channel: Channel, justRecorded: boolean): string {
  if (justRecorded) {
    return (
      `Got it. Your note is saved in ${channel.name} for the next night owl. ` +
      `Say listen to hear the latest, leave another note, or switch channel.`
    );
  }
  return `Welcome back to ${channel.name}. Say listen, leave a note, or switch channel.`;
}

/**
 * TwiML returned from the <Connect> action callback when the host hands
 * off to record a voice note. <Record> captures the caller's audio;
 * Twilio then POSTs the recording details to /record-complete, which
 * saves the note and reconnects the caller to the host.
 */
export function recordNoteTwiml(
  env: Env,
  request: Request,
  channel: Channel,
  callerLabel: string,
): string {
  const base = publicBaseUrl(env, request);
  const params = new URLSearchParams({
    channel: channel.id,
    callerLabel,
  }).toString();
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Joanna">After the beep, leave your note for ${xmlEscape(channel.name)}. Up to a minute. Press pound when you're done, or just pause and I'll save it.</Say>
  <Record
      action="${xmlEscape(`${base}/record-complete?${params}`)}"
      method="POST"
      maxLength="60"
      timeout="5"
      finishOnKey="#"
      playBeep="true"
      trim="trim-silence"
      transcribe="true"
      transcribeCallback="${xmlEscape(`${base}/transcription?${params}`)}"
      recordingStatusCallback="${xmlEscape(`${base}/recording-status?${params}`)}"
      recordingStatusCallbackMethod="POST"
      recordingStatusCallbackEvent="completed" />
  <Say voice="Polly.Joanna">I didn't catch a note that time. No worries, let's get you back to the channel.</Say>
  <Redirect method="POST">${xmlEscape(`${base}/record-complete?${params}&empty=1`)}</Redirect>
</Response>`;
}

export function sayHangupTwiml(message: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Joanna">${xmlEscape(message)}</Say>
  <Hangup />
</Response>`;
}

export function twimlResponse(twiml: string): Response {
  return new Response(twiml, {
    headers: { "Content-Type": "text/xml; charset=utf-8" },
  });
}
