/**
 * Twilio request signature validation (X-Twilio-Signature), implemented
 * with WebCrypto so it runs in Cloudflare Workers with no dependencies.
 *
 * Algorithm (Twilio docs, "Validating requests are coming from Twilio"):
 *   data = full URL Twilio requested (scheme, host, path, query string)
 *        + for POST: every form parameter, sorted by name,
 *          name and value concatenated with no delimiter
 *   signature = base64( HMAC-SHA1(authToken, data) )
 *
 * For the Conversation Relay WebSocket handshake (a GET upgrade), Twilio
 * signs the wss:// URL exactly as configured in TwiML, so callers pass
 * that URL here rather than the https:// request URL the Worker sees.
 */

async function hmacSha1Base64(key: string, data: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    new TextEncoder().encode(data),
  );
  let binary = "";
  for (const byte of new Uint8Array(sig)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function isValidTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string>,
  signature: string | null,
): Promise<boolean> {
  if (!signature) return false;
  const data = Object.keys(params)
    .sort()
    .reduce((acc, name) => acc + name + params[name], url);
  const expected = await hmacSha1Base64(authToken, data);
  return timingSafeEqual(expected, signature);
}
