// Royal Road session-cookie persistence (1 Jan 2027, local design).
// The identity cookie is a bearer secret: it is stored in Supabase
// ONLY as AES-256-GCM ciphertext (key in server env
// RR_COOKIE_ENCRYPTION_KEY, never in the DB), in a table with RLS
// enabled, no anon/authenticated grants or policies, accessed only
// with the service-role key from server env. Cookie values are never
// logged. Restarts load the cached cookie; a Firecrawl login happens
// only when expiry is within RR_REFRESH_BEFORE_MS, the cookie is
// missing/expired, or RR rejects it (403). A DB lock row makes the
// refresh single-flight across Heroku + Northflank.
import crypto from "node:crypto";

export const RR_REFRESH_BEFORE_MS = 3 * 24 * 60 * 60 * 1000; // user: 2-3 days before expiry
export const RR_LOCK_MS = 3 * 60 * 1000;

export function rrCookieNeedsRefresh(expiresAt, now = Date.now()) {
  return !expiresAt || expiresAt - now <= RR_REFRESH_BEFORE_MS;
}
export function rrCookieUsable(expiresAt, now = Date.now()) {
  return !!expiresAt && expiresAt > now;
}

function encryptionKey(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  const buf = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, "hex") : Buffer.from(s, "base64");
  return buf.length === 32 ? buf : null;
}

export function encryptCookie(cookie, keyRaw) {
  const key = encryptionKey(keyRaw);
  if (!key) throw new Error("RR_COOKIE_ENCRYPTION_KEY must be 32 bytes (base64 or hex)");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(cookie), "utf8"), cipher.final()]);
  return {
    cookie_ciphertext: ciphertext.toString("base64"),
    cookie_iv: iv.toString("base64"),
    cookie_auth_tag: cipher.getAuthTag().toString("base64"),
  };
}

export function decryptCookie(row, keyRaw) {
  const key = encryptionKey(keyRaw);
  if (!key || !row?.cookie_ciphertext || !row?.cookie_iv || !row?.cookie_auth_tag) return "";
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(row.cookie_iv, "base64"));
    decipher.setAuthTag(Buffer.from(row.cookie_auth_tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(row.cookie_ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return ""; // tampered / wrong key: treat as no cookie, never log values
  }
}

// Minimal PostgREST client (no new dependency). fetchImpl injectable
// for tests. All requests carry the service-role key server-side only.
export function createRoyalRoadCookieStore({
  url = process.env.SUPABASE_URL || "",
  serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "",
  encryptionKey: keyRaw = process.env.RR_COOKIE_ENCRYPTION_KEY || "",
  fetchImpl = fetch,
  owner = `${process.pid}-${crypto.randomUUID()}`,
} = {}) {
  const base = String(url).replace(/\/$/, "");
  const configured = !!(base && serviceKey && encryptionKey(keyRaw));
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };
  async function req(path, init = {}) {
    const res = await fetchImpl(`${base}/rest/v1/${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers || {}) },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`cookie store HTTP ${res.status}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  return {
    configured,
    owner,
    async load() {
      if (!configured) return null;
      const rows = await req("royalroad_cookie_store?id=eq.royalroad&select=*");
      const row = Array.isArray(rows) ? rows[0] : null;
      if (!row) return null;
      const cookie = decryptCookie(row, keyRaw);
      return {
        cookie,
        expiresAt: row.expires_at ? Date.parse(row.expires_at) : 0,
        updatedAt: row.updated_at ? Date.parse(row.updated_at) : 0,
        lockUntil: row.refresh_lock_until ? Date.parse(row.refresh_lock_until) : 0,
      };
    },
    // Atomic claim: succeeds only if no live lock. Ensures the row
    // exists first (insert-ignore), then conditional PATCH.
    async claimRefresh(now = Date.now()) {
      if (!configured) return true; // memory-only mode: local single-flight only
      await req("royalroad_cookie_store?on_conflict=id", {
        method: "POST",
        headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
        body: JSON.stringify({ id: "royalroad" }),
      });
      const until = new Date(now + RR_LOCK_MS).toISOString();
      const nowIso = new Date(now).toISOString();
      const rows = await req(
        `royalroad_cookie_store?id=eq.royalroad&or=(refresh_lock_until.is.null,refresh_lock_until.lt.${encodeURIComponent(nowIso)})`,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ refresh_lock_until: until, refresh_lock_owner: owner }),
        }
      );
      return Array.isArray(rows) && rows.length === 1;
    },
    async save(cookie, expiresAt) {
      if (!configured) return false;
      const rows = await req(
        `royalroad_cookie_store?id=eq.royalroad&refresh_lock_owner=eq.${encodeURIComponent(owner)}`,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({
            ...encryptCookie(cookie, keyRaw),
            expires_at: new Date(expiresAt).toISOString(),
            updated_at: new Date().toISOString(),
            refresh_lock_until: null,
            refresh_lock_owner: null,
          }),
        }
      );
      return Array.isArray(rows) && rows.length === 1;
    },
    async release() {
      if (!configured) return;
      await req(
        `royalroad_cookie_store?id=eq.royalroad&refresh_lock_owner=eq.${encodeURIComponent(owner)}`,
        {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ refresh_lock_until: null, refresh_lock_owner: null }),
        }
      ).catch(() => {});
    },
  };
}
