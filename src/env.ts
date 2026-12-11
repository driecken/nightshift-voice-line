export interface Env {
  /** Durable Object namespace: one CallSession per phone call. */
  CALL_SESSION: DurableObjectNamespace;
  /** KV namespace holding voice-note metadata per channel. */
  NOTES: KVNamespace;

  // --- Secrets (wrangler secret put / .dev.vars) ---
  /** Google AI Studio key for the Gemini host. Optional: without it the
   *  host falls back to canned lines so the call flow still works. */
  GEMINI_API_KEY?: string;
  /** Twilio auth token: signature validation + recording audio proxy. */
  TWILIO_AUTH_TOKEN?: string;
  /** Twilio account SID: recording audio proxy basic auth. */
  TWILIO_ACCOUNT_SID?: string;
  /** Guards POST /admin/seed. */
  ADMIN_TOKEN?: string;

  // --- Vars (wrangler.toml [vars]) ---
  GEMINI_MODEL?: string;
  VALIDATE_TWILIO_SIGNATURE?: string;
  TTS_PROVIDER?: string;
  TTS_VOICE?: string;
  TRANSCRIPTION_PROVIDER?: string;
  PUBLIC_BASE_URL?: string;
}
