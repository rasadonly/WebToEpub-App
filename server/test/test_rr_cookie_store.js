import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  createRoyalRoadCookieStore, encryptCookie, decryptCookie,
  rrCookieNeedsRefresh, rrCookieUsable, RR_REFRESH_BEFORE_MS,
} from "../src/royalRoadCookieStore.js";

const KEY = crypto.randomBytes(32).toString("base64");
const DAY = 24 * 60 * 60 * 1000;

test("rr cookie: refresh window is 3 days before expiry", () => {
  const now = Date.now();
  assert.equal(rrCookieNeedsRefresh(now + 14 * DAY, now), false);
  assert.equal(rrCookieNeedsRefresh(now + RR_REFRESH_BEFORE_MS, now), true);
  assert.equal(rrCookieNeedsRefresh(now + 2 * DAY, now), true);
  assert.equal(rrCookieNeedsRefresh(0, now), true);
  assert.equal(rrCookieUsable(now + DAY, now), true);
  assert.equal(rrCookieUsable(now - 1, now), false);
});

test("rr cookie: AES-GCM roundtrip, tamper and wrong key yield empty", () => {
  const row = encryptCookie(".AspNetCore.Identity.Application=secret-value", KEY);
  assert.ok(!JSON.stringify(row).includes("secret-value"));
  assert.equal(decryptCookie(row, KEY), ".AspNetCore.Identity.Application=secret-value");
  const tampered = { ...row, cookie_ciphertext: Buffer.from("x".repeat(40)).toString("base64") };
  assert.equal(decryptCookie(tampered, KEY), "");
  assert.equal(decryptCookie(row, crypto.randomBytes(32).toString("base64")), "");
  assert.throws(() => encryptCookie("x", "short"), /32 bytes/);
});

// In-memory PostgREST mock honouring the conditional lock PATCH.
function mockStore() {
  let row = null;
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : {};
    const reply = (data) => ({ ok: true, status: 200, text: async () => JSON.stringify(data) });
    if (init.method === "POST") { if (!row) row = { id: "royalroad" }; return reply(null); }
    if (init.method === "PATCH") {
      if (!row) return reply([]);
      const lockFilter = u.searchParams.get("or");
      const ownerFilter = u.searchParams.get("refresh_lock_owner");
      if (lockFilter && row.refresh_lock_until && Date.parse(row.refresh_lock_until) > Date.now()) return reply([]);
      if (ownerFilter && row.refresh_lock_owner !== ownerFilter.replace("eq.", "")) return reply([]);
      Object.assign(row, body);
      return reply([row]);
    }
    return reply(row ? [row] : []);
  };
  const mk = (owner) => createRoyalRoadCookieStore({
    url: "https://example.supabase.co", serviceKey: "svc", encryptionKey: KEY, fetchImpl, owner,
  });
  return { mk, row: () => row };
}

test("rr cookie store: save/load roundtrip, ciphertext only in DB row", async () => {
  const { mk, row } = mockStore();
  const a = mk("instance-a");
  assert.equal(await a.claimRefresh(), true);
  const expiresAt = Date.now() + 14 * DAY;
  assert.equal(await a.save(".AspNetCore.Identity.Application=topsecret", expiresAt), true);
  assert.ok(!JSON.stringify(row()).includes("topsecret"));
  const loaded = await mk("instance-b").load();
  assert.equal(loaded.cookie, ".AspNetCore.Identity.Application=topsecret");
  assert.equal(loaded.expiresAt, expiresAt);
});

test("rr cookie store: lock is single-flight across instances", async () => {
  const { mk } = mockStore();
  const a = mk("instance-a"), b = mk("instance-b");
  assert.equal(await a.claimRefresh(), true);
  assert.equal(await b.claimRefresh(), false); // live lock held by a
  await a.release();
  assert.equal(await b.claimRefresh(), true);
  // Non-owner cannot save over the lock holder.
  assert.equal(await a.save("x=y", Date.now() + DAY), false);
});

test("rr cookie store: unconfigured without service key or encryption key", () => {
  assert.equal(createRoyalRoadCookieStore({ url: "https://x.co", serviceKey: "", encryptionKey: KEY }).configured, false);
  assert.equal(createRoyalRoadCookieStore({ url: "https://x.co", serviceKey: "s", encryptionKey: "" }).configured, false);
});
