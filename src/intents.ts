import { channelMentionedIn, type Channel } from "./channels";

/**
 * Deterministic intent routing for the three things callers actually do.
 * Actions (listen / record / switch) must never depend on an LLM parsing
 * them correctly at 2am, so they are matched here first; everything else
 * goes to Gemini for a warm, in-character reply.
 */

export type Intent =
  | { kind: "listen" }
  | { kind: "record" }
  | { kind: "switch"; channel?: Channel }
  | { kind: "repeat" }
  | { kind: "help" }
  | { kind: "goodbye" }
  | { kind: "chat" };

const RECORD_RE =
  /\b(leave|record|add|post|make|drop)\b[^.]*\b(note|message|voicemail)\b|\bmy turn\b|\bi('ll| will) (leave|record|say)\b/;
const LISTEN_RE =
  /\b(listen|play|hear|read)\b|\b(notes|messages|voicemails)\b|\bwhat('s| is) (new|happening|going on)\b/;
const SWITCH_RE = /\b(switch|change|move|take me|go to|other channel|next channel)\b/;
const REPEAT_RE = /\b(repeat|again|one more time|play (that|it|them) again)\b/;
const HELP_RE = /\b(help|options|menu|what can (you|i) do|how does this work)\b/;
const GOODBYE_RE =
  /\b(goodbye|good ?night|bye|hang up|that('s| is) all|i('m| am) done|gotta go|got to go)\b/;

export function detectIntent(rawText: string): Intent {
  const text = rawText.toLowerCase().trim();
  if (!text) return { kind: "chat" };

  // Order matters: "leave a note" contains "note" (listen), and
  // "switch to the nurses" contains a channel name.
  if (GOODBYE_RE.test(text)) return { kind: "goodbye" };
  if (RECORD_RE.test(text)) return { kind: "record" };

  const mentioned = channelMentionedIn(text);
  if (SWITCH_RE.test(text) || (mentioned && /\b(channel|to the|over to)\b/.test(text))) {
    return { kind: "switch", channel: mentioned };
  }
  if (REPEAT_RE.test(text)) return { kind: "repeat" };
  if (LISTEN_RE.test(text)) return { kind: "listen" };
  if (HELP_RE.test(text)) return { kind: "help" };
  return { kind: "chat" };
}

/** "I'm Sam" / "my name is Sam" / "this is Sam" → "Sam", for note labels. */
export function captureCallerName(rawText: string): string | undefined {
  const match = rawText.match(
    /\b(?:i'?m|i am|my name is|this is)\s+([A-Z][a-z]{1,20})\b/,
  );
  if (!match) return undefined;
  const name = match[1];
  // Avoid capturing sentence words ("I'm tired", "I'm driving").
  const stop = new Set([
    "Tired", "Driving", "Here", "Just", "Not", "So", "Really", "On", "In",
    "At", "A", "The", "Good", "Fine", "Okay", "Ok", "Sorry", "Trying",
  ]);
  return stop.has(name) ? undefined : name;
}
