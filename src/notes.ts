import type { Env } from "./env";
import seedNotes from "../seed/seed-notes.json";

/**
 * Voice notes live in KV as one JSON array per channel (newest first).
 * That is deliberately simple for a hackathon: reads are one KV get, and
 * write contention is a non-issue at phone-line scale. The tradeoff is
 * last-writer-wins if two callers leave notes in the same channel at the
 * exact same moment — acceptable here, noted in the README.
 */

export interface VoiceNote {
  id: string;
  channel: string;
  /** How the host introduces the caller, e.g. "Marcus, delivering downtown". */
  callerLabel: string;
  /** Speech-to-text of the note. Null until Twilio's transcription lands. */
  transcript: string | null;
  /**
   * Public URL Conversation Relay can `play`. For recorded notes this is
   * our own /audio/:id proxy (Twilio recording URLs may require basic
   * auth, which `play` cannot send). Null = play the transcript via TTS.
   */
  audioUrl: string | null;
  /** Twilio RecordingSid for recorded notes; used to attach transcript. */
  recordingSid?: string;
  /** Original Twilio recording URL (without file extension). */
  recordingUrl?: string;
  durationSeconds?: number;
  createdAt: string;
  seed?: boolean;
}

const MAX_NOTES_PER_CHANNEL = 50;

const channelKey = (channelId: string) => `channel:${channelId}:notes`;
const noteKey = (id: string) => `note:${id}`;
const recordingKey = (recordingSid: string) => `recording:${recordingSid}`;

const SEED_NOTES = seedNotes as VoiceNote[];

export function seedNotesForChannel(channelId: string): VoiceNote[] {
  return SEED_NOTES.filter((n) => n.channel === channelId).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

/**
 * Latest notes for a channel, newest first. Falls back to the bundled
 * seed notes when KV is empty, so judges never hear an empty channel
 * even before anyone runs the seed script.
 */
export async function listNotes(env: Env, channelId: string): Promise<VoiceNote[]> {
  const stored = await env.NOTES.get<VoiceNote[]>(channelKey(channelId), "json");
  if (stored && stored.length > 0) return stored;
  return seedNotesForChannel(channelId);
}

export async function getNote(env: Env, id: string): Promise<VoiceNote | null> {
  const stored = await env.NOTES.get<VoiceNote>(noteKey(id), "json");
  if (stored) return stored;
  return SEED_NOTES.find((n) => n.id === id) ?? null;
}

/** Insert or update a note, keeping the per-channel list newest-first. */
export async function saveNote(env: Env, note: VoiceNote): Promise<void> {
  const existing =
    (await env.NOTES.get<VoiceNote[]>(channelKey(note.channel), "json")) ?? [];
  const next = [note, ...existing.filter((n) => n.id !== note.id)].slice(
    0,
    MAX_NOTES_PER_CHANNEL,
  );
  await Promise.all([
    env.NOTES.put(channelKey(note.channel), JSON.stringify(next)),
    env.NOTES.put(noteKey(note.id), JSON.stringify(note)),
    note.recordingSid
      ? env.NOTES.put(recordingKey(note.recordingSid), note.id)
      : Promise.resolve(),
  ]);
}

/** Patch a note found by its Twilio RecordingSid (transcription/status callbacks). */
export async function updateNoteByRecordingSid(
  env: Env,
  recordingSid: string,
  patch: Partial<VoiceNote>,
): Promise<VoiceNote | null> {
  const noteId = await env.NOTES.get(recordingKey(recordingSid));
  if (!noteId) return null;
  const note = await getNote(env, noteId);
  if (!note) return null;
  const updated = { ...note, ...patch, id: note.id, channel: note.channel };
  await saveNote(env, updated);
  return updated;
}

/** Write all bundled seed notes into KV. Returns how many were written. */
export async function seedAllNotes(env: Env): Promise<number> {
  // Oldest first so saveNote's newest-first ordering ends up correct.
  const sorted = [...SEED_NOTES].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  for (const note of sorted) {
    await saveNote(env, note);
  }
  return sorted.length;
}

/** "about 20 minutes ago" / "earlier tonight" — spoken-friendly age. */
export function spokenAge(iso: string, now = new Date()): string {
  const minutes = Math.max(
    0,
    Math.round((now.getTime() - new Date(iso).getTime()) / 60000),
  );
  if (minutes < 2) return "just now";
  if (minutes < 60) return `about ${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 12) return hours === 1 ? "about an hour ago" : `about ${hours} hours ago`;
  return "earlier";
}
