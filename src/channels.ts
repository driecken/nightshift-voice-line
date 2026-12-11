/** The AI host's name. Change it here and everywhere follows. */
export const HOST_NAME = "Nocturne";

export interface Channel {
  id: string;
  /** Spoken/display name, e.g. "Ames at 2am". */
  name: string;
  /** One-line flavor the host can use when introducing the channel. */
  vibe: string;
  /** Words a caller might say to ask for this channel. */
  aliases: string[];
}

export const CHANNELS: Channel[] = [
  {
    id: "ames-2am",
    name: "Ames at 2am",
    vibe: "delivery drivers, students, and everyone still up in Ames, Iowa",
    aliases: ["ames", "iowa", "home", "local"],
  },
  {
    id: "truckers-i80",
    name: "Truckers on I-80",
    vibe: "long-haul drivers crossing the country while it sleeps",
    aliases: ["trucker", "truckers", "truck", "i-80", "i80", "interstate", "highway", "road"],
  },
  {
    id: "nurses-break",
    name: "Nurses on break",
    vibe: "nurses and hospital crew stealing fifteen quiet minutes",
    aliases: ["nurse", "nurses", "hospital", "medical", "break room"],
  },
];

export const DEFAULT_CHANNEL = CHANNELS[0];

export function channelById(id: string | null | undefined): Channel {
  return CHANNELS.find((c) => c.id === id) ?? DEFAULT_CHANNEL;
}

/** Find a channel mentioned in free-form speech, if any. */
export function channelMentionedIn(text: string): Channel | undefined {
  const lower = ` ${text.toLowerCase()} `;
  return CHANNELS.find((c) =>
    c.aliases.some((alias) => lower.includes(alias)),
  );
}

/** The channel after `current` in the list (DTMF "next channel"). */
export function nextChannel(current: Channel): Channel {
  const i = CHANNELS.findIndex((c) => c.id === current.id);
  return CHANNELS[(i + 1) % CHANNELS.length];
}

export function channelListSpoken(): string {
  return CHANNELS.map((c) => c.name).join(", ");
}
