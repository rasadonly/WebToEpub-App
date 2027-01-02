import test from "node:test";
import assert from "node:assert/strict";
import { createFirecrawlCapStore } from "../src/firecrawlCapStore.js";
import { meterFirecrawlCharge, firecrawlUsage } from "../src/firecrawlSession.js";
import { recordFirecrawl, telemetryTotals, newJobTelemetry, withJobTelemetry } from "../src/telemetry.js";

const MONTH = "2027-01";

// In-memory PostgREST mock honouring the firecrawl_charge RPC contract:
// atomic increment of the month row, returns the new shared total.
function mockCap() {
  const rows = new Map(); // month -> { month, credits, by_host }
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname + u.search, method: init.method || "GET", headers: init.headers });
    const reply = (data, status = 200) => ({
      ok: status < 300, status, text: async () => JSON.stringify(data),
    });
    if (u.pathname.endsWith("/rpc/firecrawl_charge")) {
      const { p_month, p_credits, p_host } = JSON.parse(init.body);
      const row = rows.get(p_month) || { month: p_month, credits: 0, by_host: {} };
      row.credits += p_credits;
      const h = row.by_host[p_host] || (row.by_host[p_host] = { credits: 0 });
      h.credits += p_credits;
      rows.set(p_month, row);
      return reply(row.credits); // scalar result: bare JSON number
    }
    if (u.pathname.endsWith("/firecrawl_credit_counter")) {
      const month = (u.searchParams.get("month") || "").replace("eq.", "");
      const row = rows.get(month);
      return reply(row ? [row] : []);
    }
    return reply({ message: "not found" }, 404);
  };
  const mk = () => createFirecrawlCapStore({
    url: "https://example.supabase.co", serviceKey: "svc-test", fetchImpl,
  });
  return { mk, rows, calls };
}

test("firecrawl cap: RPC increment is shared across instances and returns the total", async () => {
  const { mk, rows, calls } = mockCap();
  const a = mk(), b = mk(); // Heroku + Northflank
  assert.equal(a.configured, true);
  assert.equal(await a.charge(MONTH, 5, "fanmtl.com"), 5);
  assert.equal(await b.charge(MONTH, 7, "www.fanmtl.com"), 12); // www normalised, same host bucket
  assert.equal(await a.charge(MONTH, 2, "indowebnovel.com"), 14);
  assert.deepEqual(rows.get(MONTH).by_host, {
    "fanmtl.com": { credits: 12 },
    "indowebnovel.com": { credits: 2 },
  });
  // Service-role headers on every request, never in the URL.
  for (const c of calls) {
    assert.equal(c.headers.Authorization, "Bearer svc-test");
    assert.ok(!c.path.includes("svc-test"));
  }
});

test("firecrawl cap: load returns the month row, null when absent", async () => {
  const { mk } = mockCap();
  const a = mk();
  assert.equal(await a.load(MONTH), null);
  await a.charge(MONTH, 9, "fanmtl.com");
  assert.deepEqual(await mk().load(MONTH), {
    month: MONTH, credits: 9, byHost: { "fanmtl.com": { credits: 9 } },
  });
  assert.equal(await a.load("2027-02"), null);
  assert.equal(await a.load("not-a-month"), null);
});

test("firecrawl cap: unconfigured store never fetches and returns null", async () => {
  let fetched = false;
  const fetchImpl = async () => { fetched = true; throw new Error("must not be called"); };
  for (const opts of [
    { url: "", serviceKey: "s" },
    { url: "https://x.co", serviceKey: "" },
    { url: "", serviceKey: "" },
  ]) {
    const store = createFirecrawlCapStore({ ...opts, fetchImpl });
    assert.equal(store.configured, false);
    assert.equal(await store.load(MONTH), null);
    assert.equal(await store.charge(MONTH, 5, "fanmtl.com"), null);
  }
  assert.equal(fetched, false);
});

test("firecrawl cap: failures are best-effort null, never throw", async () => {
  const http500 = createFirecrawlCapStore({
    url: "https://example.supabase.co", serviceKey: "s",
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => "boom" }),
  });
  assert.equal(await http500.load(MONTH), null);
  assert.equal(await http500.charge(MONTH, 5, "fanmtl.com"), null);

  const networkDown = createFirecrawlCapStore({
    url: "https://example.supabase.co", serviceKey: "s",
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
  });
  assert.equal(await networkDown.load(MONTH), null);
  assert.equal(await networkDown.charge(MONTH, 5, "fanmtl.com"), null);

  // Invalid charges are refused locally without a request.
  const { mk, calls } = mockCap();
  const a = mk();
  assert.equal(await a.charge(MONTH, 0, "fanmtl.com"), null);
  assert.equal(await a.charge(MONTH, -3, "fanmtl.com"), null);
  assert.equal(await a.charge("2027-13-01", 5, "fanmtl.com"), null);
  assert.equal(calls.length, 0);
});

test("firecrawl metering: per-host credits/sessions/scrapes by kind", () => {
  const byHost = {};
  meterFirecrawlCharge(byHost, 5, "www.fanmtl.com", "scrape");
  meterFirecrawlCharge(byHost, 2, "fanmtl.com", "unlock");
  meterFirecrawlCharge(byHost, 11, "fanmtl.com", "time");
  meterFirecrawlCharge(byHost, 2, "fanmtl.com", "reunlock");
  meterFirecrawlCharge(byHost, 5, "indowebnovel.com", "scrapeHtml");
  // Royal Road login is cap-exempt (user rule 2 Jan 2027): metered as
  // exemptCredits, never in the cap-counted credits.
  meterFirecrawlCharge(byHost, 5, "royalroad.com", "rr-login", { exempt: true });
  meterFirecrawlCharge(byHost, 2, "royalroad.com", "rr-login", { scrapes: 0, fetch: false, exempt: true });
  assert.deepEqual(byHost["fanmtl.com"], { credits: 20, sessions: 1, scrapes: 1, fetches: 0, chapters: 0 });
  assert.deepEqual(byHost["indowebnovel.com"], { credits: 5, sessions: 0, scrapes: 1, fetches: 0, chapters: 0 });
  assert.deepEqual(byHost["royalroad.com"], { credits: 0, sessions: 0, scrapes: 1, fetches: 0, chapters: 0, exemptCredits: 7 });
  // Zero-credit time remainder still meters the session's host entry.
  meterFirecrawlCharge(byHost, 0, "novelcool.com", "time");
  assert.deepEqual(byHost["novelcool.com"], { credits: 0, sessions: 0, scrapes: 0, fetches: 0, chapters: 0 });
});

test("firecrawl telemetry: totals per host and per-job credits", async () => {
  const host = "telemetry-test.example";
  recordFirecrawl(host, 5, "scrape");
  recordFirecrawl(host, 2, "unlock");
  recordFirecrawl(host, 2, "rr-login", { fetch: false });
  assert.deepEqual(telemetryTotals.firecrawl[host], { credits: 9, fetches: 1 });

  const ctx = newJobTelemetry(host);
  await withJobTelemetry(ctx, async () => {
    recordFirecrawl(host, 5, "scrapeHtml");
    recordFirecrawl(host, 3, "time");
  });
  assert.equal(ctx.firecrawlCredits, 8);
  assert.deepEqual(telemetryTotals.firecrawl[host], { credits: 17, fetches: 2 });
  // Guarded: junk input never throws.
  recordFirecrawl(null, "x", "scrape");
  recordFirecrawl(host, -1, "scrape");
});

test("firecrawl usage snapshot: shape and cap arithmetic", () => {
  const u = firecrawlUsage();
  assert.match(u.month, /^\d{4}-\d{2}$/);
  assert.ok(Number.isFinite(u.credits) && u.credits >= 0);
  assert.ok(u.cap > 0);
  assert.equal(u.capLeft, u.cap - u.credits);
  assert.equal(typeof u.byHost, "object");
  // Snapshot is a copy: mutating it must not corrupt live metering.
  u.byHost["mutated.example"] = { credits: 999 };
  assert.equal(firecrawlUsage().byHost["mutated.example"], undefined);
});
