import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import {
  channelById,
  channelListSpoken,
  nextChannel,
  HOST_NAME,
  type Channel,
} from "./channels";
import { detectIntent, captureCallerName } from "./intents";
import { listNotes, spokenAge, type VoiceNote } from "./notes";
import { streamGeminiReply, FALLBACK_LINES, type ChatTurn } from "./gemini";

/**
 * One Durable Object per phone call (keyed by Twilio CallSid).
 *
 * It speaks the Conversation Relay WebSocket protocol:
 *   in:  setup / prompt / interrupt / dtmf / info / error
 *   out: text tokens (streamed LLM speech), play (recorded voice notes),
 *        end (handoff back to TwiML — used to record a note)
 *
 * Session state is persisted to DO storage so the same instance picks
 * the conversation back up after the record-a-note handoff reconnects.
 * Docs: https://www.twilio.com/docs/voice/conversationrelay/websocket-messages
 */

interface SessionState {
  channelId: string;
  callerName?: string;
  history: ChatTurn[];
}

type RelayMessage =
  | { type: "setup"; callSid?: string; from?: string; customParameters?: Record<string, string> }
  | { type: "prompt"; voicePrompt?: string; last?: boolean }
  | { type: "interrupt"; utteranceUntilInterrupt?: string }
  | { type: "dtmf"; digit?: string }
  | { type: "info"; name?: string; value?: unknown }
  | { type: "error"; description?: string };

const MAX_HISTORY_TURNS = 12;
const NOTES_PER_LISTEN = 3;

export class CallSession extends DurableObject<Env> {
  private channel: Channel = channelById(undefined);
  private callerName: string | undefined;
  private history: ChatTurn[] = [];
  private abort: AbortController | undefined;
  private loaded = false;

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    // Hibernation API: the DO can sleep between messages without
    // dropping the call's socket.
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    let msg: RelayMessage;
    try {
      msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }

    switch (msg.type) {
      case "setup":
        await this.onSetup(msg);
        break;
      case "prompt":
        if (msg.last === false) return; // partial transcript; wait for final
        await this.onPrompt(ws, (msg.voicePrompt ?? "").trim());
        break;
      case "interrupt":
        // Caller barged in: stop generating so stale speech never plays.
        this.abort?.abort();
        break;
      case "dtmf":
        await this.onDtmf(ws, msg.digit ?? "");
        break;
      case "error":
        console.error("Conversation Relay error:", msg.description);
        break;
      case "info":
        break; // diagnostics only
    }
  }

  async webSocketClose(): Promise<void> {
    this.abort?.abort();
  }

  async webSocketError(): Promise<void> {
    this.abort?.abort();
  }

  // --- session lifecycle -------------------------------------------------

  private async onSetup(
    msg: Extract<RelayMessage, { type: "setup" }>,
  ): Promise<void> {
    if (!this.loaded) {
      const saved = await this.ctx.storage.get<SessionState>("session");
      if (saved) {
        this.channel = channelById(saved.channelId);
        this.callerName = saved.callerName;
        this.history = saved.history ?? [];
      }
      this.loaded = true;
    }
    const params = msg.customParameters ?? {};
    if (params.channel) this.channel = channelById(params.channel);
    await this.persist();
    // No greeting here: the TwiML welcomeGreeting already spoke, so the
    // caller hears the host instantly while this socket connects.
  }

  private async persist(): Promise<void> {
    const state: SessionState = {
      channelId: this.channel.id,
      callerName: this.callerName,
      history: this.history.slice(-MAX_HISTORY_TURNS),
    };
    await this.ctx.storage.put("session", state);
  }

  private remember(role: ChatTurn["role"], text: string): void {
    this.history.push({ role, text });
    this.history = this.history.slice(-MAX_HISTORY_TURNS);
  }

  // --- outbound helpers ----------------------------------------------------

  private send(ws: WebSocket, message: Record<string, unknown>): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // Socket already gone (caller hung up); nothing useful to do.
    }
  }

  /** Speak one complete line (single talk cycle). */
  private say(ws: WebSocket, text: string): void {
    this.send(ws, { type: "text", token: text, last: true, interruptible: true });
    this.remember("model", text);
  }

  /** Hand control back to TwiML via the <Connect> action callback. */
  private handoff(ws: WebSocket, data: Record<string, unknown>): void {
    this.send(ws, { type: "end", handoffData: JSON.stringify(data) });
  }

  // --- intents -------------------------------------------------------------

  private async onPrompt(ws: WebSocket, text: string): Promise<void> {
    if (!text) return;
    this.abort?.abort();
    this.remember("user", text);

    const name = captureCallerName(text);
    if (name) this.callerName = name;

    const intent = detectIntent(text);
    switch (intent.kind) {
      case "listen":
      case "repeat":
        await this.playLatestNotes(ws);
        break;
      case "record":
        await this.startRecording(ws);
        break;
      case "switch":
        await this.switchChannel(ws, intent.channel ?? nextChannel(this.channel));
        break;
      case "help":
        this.say(
          ws,
          `Here's the deal: say listen to hear notes in ${this.channel.name}, ` +
            `leave a note to record yours, or switch channel. Channels are ${channelListSpoken()}. ` +
            `You can also press 1 to listen, 2 to record, 3 to switch.`,
        );
        break;
      case "goodbye":
        await this.persist();
        this.handoff(ws, { action: "goodbye" });
        return;
      case "chat":
        await this.chatWithHost(ws);
        break;
    }
    await this.persist();
  }

  private async onDtmf(ws: WebSocket, digit: string): Promise<void> {
    this.abort?.abort();
    switch (digit) {
      case "1":
        await this.playLatestNotes(ws);
        break;
      case "2":
        await this.startRecording(ws);
        break;
      case "3":
        await this.switchChannel(ws, nextChannel(this.channel));
        break;
      case "0":
        this.say(
          ws,
          `Press 1 to listen, 2 to leave a note, 3 to switch channel. Or just talk to me, I'm ${HOST_NAME}.`,
        );
        break;
      default:
        return;
    }
    await this.persist();
  }

  private async switchChannel(ws: WebSocket, channel: Channel): Promise<void> {
    this.channel = channel;
    const notes = await listNotes(this.env, channel.id);
    this.say(
      ws,
      `You're now in ${channel.name}, with ${channel.vibe}. ` +
        `${notes.length === 1 ? "One note is" : `${notes.length} notes are`} waiting. ` +
        `Say listen to hear them, or leave one of your own.`,
    );
  }

  /**
   * Play the newest notes: host intro (TTS), then the note itself —
   * recorded audio via the `play` message when we have it, otherwise
   * the transcript read aloud. Messages queue in order; preemptible is
   * false so the outro never cuts a note off, and interruptible is true
   * so the caller can barge in at any time.
   */
  private async playLatestNotes(ws: WebSocket): Promise<void> {
    const notes = (await listNotes(this.env, this.channel.id)).slice(
      0,
      NOTES_PER_LISTEN,
    );
    if (notes.length === 0) {
      this.say(
        ws,
        `It's quiet in ${this.channel.name} so far tonight. You could be the first voice here. Say leave a note whenever you're ready.`,
      );
      return;
    }

    this.say(
      ws,
      `Here's the latest from ${this.channel.name}. ${notes.length === 1 ? "One note" : `${notes.length} notes`}, newest first.`,
    );
    for (const note of notes) {
      this.playNote(ws, note);
    }
    this.say(
      ws,
      `That's the latest. Say leave a note to add your voice, listen to hear them again, or switch channel.`,
    );
  }

  private playNote(ws: WebSocket, note: VoiceNote): void {
    this.say(
      ws,
      `From ${note.callerLabel}, ${spokenAge(note.createdAt)}:`,
    );
    if (note.audioUrl) {
      this.send(ws, {
        type: "play",
        source: note.audioUrl,
        loop: 1,
        interruptible: true,
        preemptible: false,
      });
    } else if (note.transcript) {
      this.say(ws, note.transcript);
    } else {
      this.say(ws, `(a note that's still being transcribed)`);
    }
  }

  /**
   * Recording handoff: Conversation Relay itself has no "record the
   * caller" message, so we end the relay session with handoffData.
   * Twilio POSTs our <Connect> action URL, which returns <Record>
   * TwiML; after recording, /record-complete saves the note and
   * reconnects the caller to this same Durable Object.
   */
  private async startRecording(ws: WebSocket): Promise<void> {
    await this.persist();
    const callerLabel = this.callerName
      ? `${this.callerName}, on the night shift`
      : "a fellow night owl";
    this.handoff(ws, {
      action: "record-note",
      channel: this.channel.id,
      callerLabel,
    });
  }

  /** Free-form chat: stream Gemini tokens straight into TTS. */
  private async chatWithHost(ws: WebSocket): Promise<void> {
    const controller = new AbortController();
    this.abort = controller;

    if (!this.env.GEMINI_API_KEY) {
      this.say(ws, FALLBACK_LINES.chat);
      return;
    }

    try {
      const notes = await listNotes(this.env, this.channel.id);
      let full = "";
      for await (const chunk of streamGeminiReply(
        this.env,
        this.channel,
        notes.length,
        this.history,
        controller.signal,
      )) {
        full += chunk;
        this.send(ws, { type: "text", token: chunk, last: false, interruptible: true });
      }
      this.send(ws, { type: "text", token: " ", last: true, interruptible: true });
      if (full.trim()) this.remember("model", full.trim());
      else this.say(ws, FALLBACK_LINES.chat);
    } catch (err) {
      if (controller.signal.aborted) return; // caller interrupted; stay quiet
      console.error("Gemini reply failed:", err);
      this.say(ws, FALLBACK_LINES.error);
    } finally {
      if (this.abort === controller) this.abort = undefined;
    }
  }
}
