#!/usr/bin/env node
/**
 * Seed KV with the bundled sample notes by calling the Worker's
 * token-guarded /admin/seed endpoint.
 *
 * Usage:
 *   ADMIN_TOKEN=... node scripts/seed.mjs https://nightshift-voice-line.<your-subdomain>.workers.dev
 *   # or: npm run seed -- https://...
 *
 * Safe to re-run: seed notes have stable IDs and overwrite themselves.
 * Note: the Worker also falls back to these seed notes in code when KV
 * is empty, so seeding is optional — it just makes them editable in KV.
 */
const base = (process.argv[2] || process.env.WORKER_URL || "").replace(/\/$/, "");
const token = process.env.ADMIN_TOKEN;

if (!base || !token) {
  console.error(
    "Usage: ADMIN_TOKEN=... node scripts/seed.mjs https://your-worker.example.com",
  );
  process.exit(1);
}

const res = await fetch(`${base}/admin/seed`, {
  method: "POST",
  headers: { Authorization: `Bearer ${token}` },
});
const body = await res.text();
if (!res.ok) {
  console.error(`Seed failed: HTTP ${res.status} ${body}`);
  process.exit(1);
}
console.log(`Seeded: ${body}`);
