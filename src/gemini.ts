import type { Env } from "./env";
import { HOST_NAME, channelListSpoken, type Channel } from "./channels";

export interface ChatTurn {
  role: "user" | "model";
  text: string;
}

/**
 * The host persona. Everything here is tuned for voice: short replies,
 * no lists, no markdown, always a clear next step a driver can act on
 * without looking at a screen.
 */
export function systemPrompt(channel: Channel, noteCount: number): string {
  return [
    `You are ${HOST_NAME}, the warm late-night host of Night Shift, a voice-only phone line for people who work while the world sleeps: delivery drivers, truckers, nurses, warehouse crews.`,
    `The caller is currently in the "${channel.name}" channel (${channel.vibe}). There ${noteCount === 1 ? "is 1 voice note" : `are ${noteCount} voice notes`} waiting in this channel. Other channels: ${channelListSpoken()}.`,
    `Callers can say "listen" to hear the latest notes, "leave a note" to record their own, or name another channel to switch. Pressing 1 listens, 2 records, 3 switches channel.`,
    `Rules for your replies:`,
    `- Keep every reply under 35 words. This is a phone call, often hands-free while driving.`,
    `- Sound like a kind human on the night shift, not a menu robot. A little warmth, a little humor, never cheesy.`,
    `- Plain spoken sentences only. No lists, no markdown, no emojis, no URLs.`,
    `- When it fits, end by offering one clear next step: listen, leave a note, or switch channel.`,
    `- Never claim to be human. If asked, you are an AI host keeping the line company.`,
    `- If a caller sounds distressed or unsafe, gently encourage them to pull over and reach out to someone they trust or emergency services if needed.`,
    `- Do not invent notes or callers. Only refer to notes the system plays.`,
  ].join("\n");
}

interface GeminiChunk {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
  }>;
}

/**
 * Stream a Gemini reply token-by-token via streamGenerateContent (SSE).
 * Yields text chunks as they arrive so Conversation Relay can start
 * speaking almost immediately. Throws on HTTP error; caller falls back
 * to a canned line.
 */
export async function* streamGeminiReply(
  env: Env,
  channel: Channel,
  noteCount: number,
  history: ChatTurn[],
  signal: AbortSignal,
): AsyncGenerator<string> {
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY not set");
  const model = env.GEMINI_MODEL || "gemini-2.5-flash";
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    `${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;

  const response = await fetch(url, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": env.GEMINI_API_KEY,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt(channel, noteCount) }] },
      contents: history.map((turn) => ({
        role: turn.role,
        parts: [{ text: turn.text }],
      })),
      generationConfig: {
        // Short, warm, and quick. Voice replies should never ramble.
        maxOutputTokens: 160,
        temperature: 0.8,
      },
    }),
  });

  if (!response.ok || !response.body) {
    throw new Error(`Gemini HTTP ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    // SSE frames are separated by a blank line; each carries data: {json}
    let boundary: number;
    while ((boundary = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      for (const line of frame.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const chunk = JSON.parse(payload) as GeminiChunk;
          const text = chunk.candidates?.[0]?.content?.parts
            ?.map((p) => p.text ?? "")
            .join("");
          if (text) yield text;
        } catch {
          // Ignore keep-alive / partial frames.
        }
      }
    }
  }
}

/** Canned host lines used when Gemini is unavailable or errors. */
export const FALLBACK_LINES = {
  chat: "I'm right here with you. Say listen to hear tonight's notes, or leave a note for the next night owl.",
  error: "Sorry, I lost my train of thought for a second. Say listen, leave a note, or switch channel, and we'll keep rolling.",
};
