import type { Env } from "./env";
import { channelById, DEFAULT_CHANNEL } from "./channels";
import {
  connectRelayTwiml,
  recordNoteTwiml,
  resumedGreeting,
  sayHangupTwiml,
  twimlResponse,
  welcomeGreeting,
  publicBaseUrl,
} from "./twiml";
import {
  getNote,
  saveNote,
  seedAllNotes,
  updateNoteByRecordingSid,
  type VoiceNote,
} from "./notes";
import { isValidTwilioSignature } from "./twilio-signature";

export { CallSession } from "./call-session";

/**
 * Night Shift Voice Line — Worker entrypoint.
 *
 *   POST /twiml             Twilio voice webhook → Conversation Relay
 *   GET  /ws                Conversation Relay WebSocket (→ Durable Object)
 *   POST /connect-action    <Connect> action callback (record handoff)
 *   POST /record-complete   <Record> action → save note, reconnect caller
 *   POST /recording-status  recording ready notification
 *   POST /transcription     Twilio transcription of a recorded note
 *   GET  /audio/:id         proxy a note's recording audio for `play`
 *   POST /admin/seed        write bundled seed notes to KV (token-guarded)
 *   GET  /                  health check
 */

async function formParams(request: Request): Promise<Record<string, string>> {
  const params: Record<string, string> = {};
  const contentType = request.headers.get("Content-Type") ?? "";
  if (contentType.includes("application/x-www-form-urlencoded") || contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    form.forEach((value, key) => {
      if (typeof value === "string") params[key] = value;
    });
  }
  return params;
}

/**
 * Enforce X-Twilio-Signature when VALIDATE_TWILIO_SIGNATURE=true.
 * Returns a 403 Response when validation fails, otherwise null.
 * `signedUrl` is the exact URL Twilio signed (https for webhooks,
 * wss for the WebSocket handshake).
 */
async function checkSignature(
  env: Env,
  request: Request,
  signedUrl: string,
  params: Record<string, string>,
): Promise<Response | null> {
  if (env.VALIDATE_TWILIO_SIGNATURE !== "true") return null;
  if (!env.TWILIO_AUTH_TOKEN) {
    console.error("VALIDATE_TWILIO_SIGNATURE=true but TWILIO_AUTH_TOKEN is not set");
    return new Response("Signature validation misconfigured", { status: 500 });
  }
  const ok = await isValidTwilioSignature(
    env.TWILIO_AUTH_TOKEN,
    signedUrl,
    params,
    request.headers.get("X-Twilio-Signature"),
  );
  return ok ? null : new Response("Invalid Twilio signature", { status: 403 });
}

function signedHttpUrl(env: Env, request: Request): string {
  const url = new URL(request.url);
  return `${publicBaseUrl(env, request)}${url.pathname}${url.search}`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === "/" || path === "/health") {
        return new Response(
          "Night Shift Voice Line is up. Point a Twilio number's voice webhook at POST /twiml.\n",
          { headers: { "Content-Type": "text/plain" } },
        );
      }

      if (path === "/twiml") return handleTwiml(request, env);
      if (path === "/ws") return handleWebSocket(request, env);
      if (path === "/connect-action") return handleConnectAction(request, env);
      if (path === "/record-complete") return handleRecordComplete(request, env);
      if (path === "/recording-status") return handleRecordingStatus(request, env);
      if (path === "/transcription") return handleTranscription(request, env);
      if (path.startsWith("/audio/")) return handleAudio(request, env, path.slice(7));
      if (path === "/admin/seed") return handleSeed(request, env);

      return new Response("Not found", { status: 404 });
    } catch (err) {
      console.error("Unhandled error:", err);
      // Never leave a caller in silence: TwiML routes get a spoken apology.
      if (path === "/twiml" || path === "/connect-action" || path === "/record-complete") {
        return twimlResponse(
          sayHangupTwiml("Sorry, night owl, something glitched on our end. Please call back in a minute."),
        );
      }
      return new Response("Internal error", { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;

/** Incoming call → connect to Conversation Relay in the default channel. */
async function handleTwiml(request: Request, env: Env): Promise<Response> {
  const params = request.method === "POST" ? await formParams(request) : {};
  const rejected = await checkSignature(env, request, signedHttpUrl(env, request), params);
  if (rejected) return rejected;

  const channel = channelById(new URL(request.url).searchParams.get("channel"));
  return twimlResponse(
    connectRelayTwiml(env, request, {
      channel,
      callSid: params.CallSid,
      welcomeGreeting: welcomeGreeting(channel),
    }),
  );
}

/** Conversation Relay WebSocket → the call's Durable Object. */
async function handleWebSocket(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const callSid = url.searchParams.get("callSid");

  // Twilio signs the wss:// URL exactly as written in TwiML.
  const signedUrl = `${publicBaseUrl(env, request).replace(/^https:/, "wss:").replace(/^http:/, "ws:")}${url.pathname}${url.search}`;
  const rejected = await checkSignature(env, request, signedUrl, {});
  if (rejected) return rejected;

  const id = callSid
    ? env.CALL_SESSION.idFromName(callSid)
    : env.CALL_SESSION.newUniqueId();
  return env.CALL_SESSION.get(id).fetch(request);
}

interface HandoffData {
  action?: string;
  channel?: string;
  callerLabel?: string;
}

/**
 * <Connect> action callback. Fires when the relay session ends — most
 * importantly when the host sends `end` with handoffData asking to
 * record a note. The TwiML we return here is what happens next.
 */
async function handleConnectAction(request: Request, env: Env): Promise<Response> {
  const params = await formParams(request);
  const rejected = await checkSignature(env, request, signedHttpUrl(env, request), params);
  if (rejected) return rejected;

  let handoff: HandoffData = {};
  try {
    handoff = JSON.parse(params.HandoffData ?? "{}") as HandoffData;
  } catch {
    // No/invalid handoff data: fall through to the default below.
  }
  const channel = channelById(handoff.channel);

  if (handoff.action === "record-note") {
    return twimlResponse(
      recordNoteTwiml(env, request, channel, handoff.callerLabel ?? "a fellow night owl"),
    );
  }
  if (handoff.action === "goodbye") {
    return twimlResponse(
      sayHangupTwiml("Thanks for keeping the night company. Drive safe, rest when you can, and call anytime. Good night."),
    );
  }
  // Session ended without a handoff (caller hung up, error, ...).
  // If the call is still live, reconnect to the host; otherwise Twilio
  // simply discards this TwiML.
  return twimlResponse(
    connectRelayTwiml(env, request, {
      channel,
      callSid: params.CallSid,
      welcomeGreeting: resumedGreeting(channel, false),
      resumed: true,
    }),
  );
}

/**
 * <Record> action: save the note, then reconnect the caller to the host
 * (same Durable Object, via CallSid) with a thank-you greeting.
 */
async function handleRecordComplete(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const params = await formParams(request);
  const rejected = await checkSignature(env, request, signedHttpUrl(env, request), params);
  if (rejected) return rejected;

  const channel = channelById(url.searchParams.get("channel"));
  const callerLabel = url.searchParams.get("callerLabel") ?? "a fellow night owl";
  const recordingUrl = params.RecordingUrl;
  const duration = Number(params.RecordingDuration ?? "0");
  const isEmpty = url.searchParams.get("empty") === "1" || !recordingUrl || duration <= 0;

  if (!isEmpty) {
    const id = crypto.randomUUID();
    const note: VoiceNote = {
      id,
      channel: channel.id,
      callerLabel,
      transcript: null, // filled in by /transcription when Twilio finishes
      // Playback goes through our proxy: Twilio recording URLs may
      // require basic auth, which Conversation Relay `play` cannot send.
      audioUrl: `${publicBaseUrl(env, request)}/audio/${id}`,
      recordingSid: params.RecordingSid,
      recordingUrl,
      durationSeconds: duration,
      createdAt: new Date().toISOString(),
    };
    await saveNote(env, note);
  }

  return twimlResponse(
    connectRelayTwiml(env, request, {
      channel,
      callSid: params.CallSid,
      welcomeGreeting: resumedGreeting(channel, !isEmpty),
      resumed: true,
      justRecorded: !isEmpty,
    }),
  );
}

/** Recording is fully processed and fetchable; refresh stored metadata. */
async function handleRecordingStatus(request: Request, env: Env): Promise<Response> {
  const params = await formParams(request);
  const rejected = await checkSignature(env, request, signedHttpUrl(env, request), params);
  if (rejected) return rejected;

  if (params.RecordingSid) {
    await updateNoteByRecordingSid(env, params.RecordingSid, {
      recordingUrl: params.RecordingUrl,
      durationSeconds: Number(params.RecordingDuration ?? "0") || undefined,
    });
  }
  return new Response(null, { status: 204 });
}

/** Twilio's transcription of a recorded note arrives here. */
async function handleTranscription(request: Request, env: Env): Promise<Response> {
  const params = await formParams(request);
  const rejected = await checkSignature(env, request, signedHttpUrl(env, request), params);
  if (rejected) return rejected;

  if (params.RecordingSid && params.TranscriptionStatus === "completed") {
    await updateNoteByRecordingSid(env, params.RecordingSid, {
      transcript: params.TranscriptionText ?? null,
    });
  }
  return new Response(null, { status: 204 });
}

/**
 * Serve a note's audio for Conversation Relay `play`.
 * Recorded notes are fetched from Twilio (with basic auth when account
 * credentials are configured) and streamed back as MP3.
 */
async function handleAudio(request: Request, env: Env, id: string): Promise<Response> {
  const note = await getNote(env, decodeURIComponent(id));
  if (!note) return new Response("Note not found", { status: 404 });

  if (!note.recordingUrl) {
    // Seed/external audio: hand the player the real URL.
    if (note.audioUrl && !note.audioUrl.includes("/audio/")) {
      return Response.redirect(note.audioUrl, 302);
    }
    return new Response("Note has no audio", { status: 404 });
  }

  const headers: Record<string, string> = {};
  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN) {
    headers.Authorization =
      "Basic " + btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`);
  }
  const upstream = await fetch(`${note.recordingUrl}.mp3`, { headers });
  if (!upstream.ok || !upstream.body) {
    console.error(`Recording fetch failed: HTTP ${upstream.status} for note ${note.id}`);
    return new Response("Recording unavailable", { status: 502 });
  }
  return new Response(upstream.body, {
    headers: {
      "Content-Type": "audio/mpeg",
      "Cache-Control": "public, max-age=86400",
    },
  });
}

/** Write bundled seed notes into KV. Token-guarded; safe to re-run. */
async function handleSeed(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return new Response("POST only", { status: 405 });
  if (!env.ADMIN_TOKEN) {
    return new Response("ADMIN_TOKEN secret is not set", { status: 503 });
  }
  if (request.headers.get("Authorization") !== `Bearer ${env.ADMIN_TOKEN}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const count = await seedAllNotes(env);
  return Response.json({ seeded: count });
}

export { DEFAULT_CHANNEL };
