// Firecrawl session fallback for hosts whose Cloudflare wall no datacenter
// route can pass (proven 2026-12-21: ShanghaiFantasy 150/150 chapters, zero
// wall hits, 34 credits). Firecrawl's browser egress is a mobile-carrier IP
// Cloudflare trusts; cookie reuse from our own IPs does NOT work
// (cf_clearance is IP-bound), so the fetch must happen inside the session.
//
// Recipe: scrape (enhanced proxy) -> interact unlock (goto + "Continue
// reading" click + verification wait) -> in-page fetch() at 4 s pacing
// (under ShanghaiFantasy's ~14 req/min rate wall) -> rotate the session
// before Firecrawl's 600 s cap. Fetches queue per host and batch (up to 5
// URLs per interact call) to stay under the free tier's 10 req/min.
//
// Cost control: estimated credits (enhanced scrape 5 + unlock 2 + ~1 per
// 30 s of session time, measured 2026-12-21) are counted against a monthly
// cap, metered per host, persisted in JOB_STATE_DIR and — when Supabase is
// configured — in a shared counter row (firecrawlCapStore.js) so restarts
// do not wipe it and Heroku + Northflank share one cap. At the cap the
// route refuses honestly instead of spending.

import fs from "node:fs";
import path from "node:path";
import { recordFirecrawl } from "./telemetry.js";
import { createFirecrawlCapStore } from "./firecrawlCapStore.js";
// Import graph: telemetry.js and firecrawlCapStore.js import nothing from
// this module (telemetry imports only node:async_hooks), and fetch/http.js
// importing both this module and telemetry creates no cycle.

const API = "https://api.firecrawl.dev";
const KEY = (process.env.FIRECRAWL_API_KEY || "").trim();
const CAP = Number.isFinite(Number(process.env.FIRECRAWL_CREDIT_CAP)) && Number(process.env.FIRECRAWL_CREDIT_CAP) > 0 ? Number(process.env.FIRECRAWL_CREDIT_CAP) : 900;
const PACING_MS = Number.isFinite(Number(process.env.FIRECRAWL_PACING_MS)) && Number(process.env.FIRECRAWL_PACING_MS) >= 0 ? Number(process.env.FIRECRAWL_PACING_MS) : 4000;
const ROTATE_MS = 9 * 60 * 1000;
// Idle close (2 Jan 2027 audit): session time bills ~1 credit per 30 s,
// so an idle session tail costs ~2 credits/min. Reopening costs ~7
// credits (enhanced scrape 5 + unlock 2) before any chapter lands.
// Breakeven: 7 / 2 ≈ 3.5 min of idle — keeping a session past that only
// pays if reuse is near-certain, which the old 10 min assumed and the
// fanmtl burn (5 jobs, 0 done, ~98 credits in a night) disproved.
// 120 s caps the wasted tail at ~4 credits while still covering the
// gap between a job's chapter batches / a quick follow-up job; a reuse
// after 2-3.5 min idle costs at most ~3 credits extra vs staying open.
const IDLE_CLOSE_MS = Number.isFinite(Number(process.env.FIRECRAWL_IDLE_CLOSE_MS)) && Number(process.env.FIRECRAWL_IDLE_CLOSE_MS) > 0 ? Number(process.env.FIRECRAWL_IDLE_CLOSE_MS) : 120000;
// fanmtl cluster added 2026-12-21: Cloudflare-walled on Heroku and Altare
// egress alike; Firecrawl session conversion verified 5/5.
// novelcool.com added 22 Dec 2026: chapters wall after ~25 fetches.
// webnovel.com removed same day: premium/paywalled, unsupported.
// alicesw.com added 22 Dec: chapter API demands a browser reader
// ticket (READER_TICKET_REQUIRED) and chapter pages carry no prose
// in HTML; only a real browser session gets text.
// royalroad.com added 30 Dec 2026: fiction/chapter 403 on every
// datacenter route, no API/export, RSS excerpts only; Firecrawl
// scrape verified 200 fiction + chapter (Mother of Learning).
// fucknovelpia.com deliberately NOT a Firecrawl host (29 Dec 2026):
// chapters are free/no-login and a plain scrape returned full prose,
// but the session in-page fetch gets the site's explicit anti-ripper
// notice ("Automated chapter extraction (WebToEpub, ...) is disabled
// on FuckNovelpia"), so the route only burns credits. See
// parsers/fucknovelpia.js.
// indowebnovel.com/.id added 2 Jan 2027: 401/Cloudflare on every
// datacenter route (live reader dead), same WP parser both domains.
// scribblehub.com added 2 Jan 2027 (Step 4A candidate #1): CF wall on
// every datacenter route, no API/RSS (per-series RSS owner-blocked),
// chapters free on-site. TOC rides the session as one in-page ajax
// POST (pagenum=-1, parsers/scribblehub.js); chapters batch 5/interact
// through the queue below. Spend is bounded by the global cap.
const DEFAULT_HOSTS = ["shanghaifantasy.com", "fanfiction.net", "trxs.cc", "fanmtl.com", "fannovel.com", "fannovels.com", "fansmtl.com", "novelcool.com", "alicesw.com", "crushnovelpo.blog", "crushread.com", "royalroad.com", "indowebnovel.com", "indowebnovel.id", "scribblehub.com", "xtruyen.vn"];
const HOSTS = (process.env.FIRECRAWL_HOSTS || "")
  .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
// Env hosts extend the defaults instead of replacing them, so a host
// added in code works on every backend even where FIRECRAWL_HOSTS is
// set; the per-backend credit cap still bounds spend.
const FIRECRAWL_HOSTS = [...new Set([...DEFAULT_HOSTS, ...HOSTS])];

export function firecrawlEnabled() {
  return Boolean(KEY);
}

export function firecrawlHost(host) {
  if (!KEY) return false;
  const h = String(host || "").toLowerCase().replace(/^www\./, "");
  return FIRECRAWL_HOSTS.some((x) => h === x || h.endsWith("." + x));
}

// --- credit accounting ------------------------------------------------------
// Per-host metering (2 Jan 2027): every charge names its host and kind
// (scrape|unlock|time|reunlock|rr-login|scrapeHtml) so spend can be
// attributed — the audit that prompted this could only guess which host
// burned the credits. byHost[host] = { credits, sessions, scrapes,
// fetches, chapters }: sessions = session opens (kind scrape), scrapes =
// enhanced scrapes bought, fetches = in-page fetches attempted (plus
// successful scrapeHtml pages), chapters = fetches that resolved with
// usable HTML. Persisted in the credit file; the shared Supabase counter
// tracks total + per-host credits only (its RPC takes just a credit delta).
const stateDir = process.env.JOB_STATE_DIR || "/tmp";
const creditFile = path.join(stateDir, "firecrawl-credits.json");
let creditState = { month: "", credits: 0, byHost: {} };
try {
  const parsed = JSON.parse(fs.readFileSync(creditFile, "utf8"));
  if (parsed && typeof parsed.month === "string" && Number.isFinite(parsed.credits)) {
    creditState = {
      month: parsed.month,
      credits: parsed.credits,
      byHost: parsed.byHost && typeof parsed.byHost === "object" ? parsed.byHost : {},
    };
  }
} catch { /* first run */ }

function monthKey() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function normHost(host) {
  return String(host || "unknown").toLowerCase().replace(/^www\./, "") || "unknown";
}

function hostEntry(byHost, host) {
  const h = normHost(host);
  const e = byHost[h] || (byHost[h] = { credits: 0, sessions: 0, scrapes: 0, fetches: 0, chapters: 0 });
  for (const k of ["credits", "sessions", "scrapes", "fetches", "chapters"]) {
    if (!Number.isFinite(e[k])) e[k] = 0;
  }
  return e;
}

/**
 * Pure metering step (exported for tests): apply one charge to a byHost
 * map. Counter defaults by kind — scrape: +1 session, +1 scrape;
 * scrapeHtml: +1 scrape; rr-login: +1 scrape (its second, interact,
 * charge passes counts { scrapes: 0, fetch: false }); unlock/time/
 * reunlock: credits only. `counts` overrides any of
 * { sessions, scrapes, fetches, chapters, fetch }.
 */
export function meterFirecrawlCharge(byHost, credits, host, kind, counts = {}) {
  const e = hostEntry(byHost, host);
  const n = Number(credits);
  // Exempt charges (Royal Road cookie refresh, user rule 2 Jan 2027:
  // "No cap for RR") are metered separately and never count toward
  // the cap total.
  if (Number.isFinite(n) && n > 0) {
    if (counts.exempt) e.exemptCredits = (Number.isFinite(e.exemptCredits) ? e.exemptCredits : 0) + n;
    else e.credits += n;
  }
  const dflt = kind === "scrape" ? { sessions: 1, scrapes: 1 }
    : kind === "scrapeHtml" || kind === "rr-login" ? { scrapes: 1 }
    : {};
  for (const k of ["sessions", "scrapes", "fetches", "chapters"]) {
    const v = counts[k] ?? dflt[k] ?? 0;
    if (Number.isFinite(v) && v) e[k] += v;
  }
  return e;
}

function persistCredits() {
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    const tmp = creditFile + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(creditState));
    fs.renameSync(tmp, creditFile);
  } catch { /* accounting must never break fetching */ }
}

let remoteKnown = { month: monthKey(), credits: 0 };

function rollMonth() {
  const m = monthKey();
  if (creditState.month !== m) {
    creditState = { month: m, credits: 0, byHost: {} };
    remoteKnown = { month: m, credits: 0 };
  }
  return m;
}

// Shared persistent counter (Supabase). Best effort throughout: when
// unconfigured or failing, behaviour is exactly the old file-only
// counter. remoteKnown is the highest shared total this process has
// seen for the month (from the boot load or a charge RPC); the cap
// check uses max(local, remoteKnown) so another backend's spend counts
// against this backend's cap too.
const capStore = createFirecrawlCapStore();

function adoptRemote(month, total, byHost) {
  if (month !== monthKey() || !Number.isFinite(total)) return;
  if (remoteKnown.month !== month) remoteKnown = { month, credits: 0 };
  if (total > remoteKnown.credits) remoteKnown.credits = total;
  rollMonth();
  let changed = false;
  if (total > creditState.credits) {
    // Adopt the shared total as the local base: the RPC takes deltas,
    // so the next local charge + RPC increment stay in step, and the
    // file now survives a restart with the global figure.
    creditState.credits = total;
    changed = true;
  }
  if (byHost && typeof byHost === "object") {
    for (const [h, v] of Object.entries(byHost)) {
      const remoteCredits = Number(v?.credits);
      if (Number.isFinite(remoteCredits)) {
        const e = hostEntry(creditState.byHost, h);
        if (remoteCredits > e.credits) { e.credits = remoteCredits; changed = true; }
      }
    }
  }
  if (changed) persistCredits();
}

// Boot load: pick up the shared month total (other backend's spend,
// pre-restart spend) without blocking module import or fetching.
if (capStore.configured) {
  const m = monthKey();
  capStore.load(m)
    .then((row) => { if (row) adoptRemote(row.month, row.credits, row.byHost); })
    .catch(() => {});
}

function charge(credits, host, kind, counts = {}) {
  const m = rollMonth();
  const n = Number(credits);
  if (!Number.isFinite(n) || n < 0) return;
  // Exempt (RR cookie refresh): metered + telemetered, but neither
  // the local cap total nor the shared counter ever sees it.
  if (!counts.exempt) creditState.credits += n;
  meterFirecrawlCharge(creditState.byHost, n, host, kind, counts);
  persistCredits();
  recordFirecrawl(normHost(host), n, kind, { fetch: counts.fetch });
  if (n > 0 && !counts.exempt && capStore.configured) {
    // Fire-and-forget: memory + file are already updated, the fetch
    // path never waits on (or throws from) the shared counter.
    capStore.charge(m, n, normHost(host))
      .then((total) => { if (total != null) adoptRemote(m, total); })
      .catch(() => {});
  }
}

// Fetch/chapter counts carry no credits, so they update memory + file
// only (the shared counter's by_host tracks credits; see migration).
function noteFetches(host, fetches, chapters) {
  rollMonth();
  const e = hostEntry(creditState.byHost, host);
  if (Number.isFinite(fetches) && fetches) e.fetches += fetches;
  if (Number.isFinite(chapters) && chapters) e.chapters += chapters;
  persistCredits();
}

function capLeft() {
  const m = monthKey();
  if (creditState.month !== m) return CAP;
  const remote = remoteKnown.month === m ? remoteKnown.credits : 0;
  return CAP - Math.max(creditState.credits, remote);
}

/** Snapshot for admin/telemetry surfaces: { month, credits, cap, capLeft, byHost }.
 *  credits is max(local, shared-known) — the figure the cap enforces. */
export function firecrawlUsage() {
  const m = monthKey();
  const local = creditState.month === m ? creditState.credits : 0;
  const remote = remoteKnown.month === m ? remoteKnown.credits : 0;
  const credits = Math.max(local, remote);
  return {
    month: m,
    credits,
    cap: CAP,
    capLeft: CAP - credits,
    byHost: creditState.month === m ? structuredClone(creditState.byHost) : {},
  };
}

// --- API --------------------------------------------------------------------
async function api(method, p, payload) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120000);
  try {
    const r = await fetch(API + p, {
      method,
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: ctrl.signal,
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* keep null */ }
    return { status: r.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

async function interact(scrapeId, body) {
  const code = "await (async () => {\n" + body + "\n})();";
  const { status, json } = await api("POST", `/v2/scrape/${scrapeId}/interact`, { code });
  if (json && typeof json.result === "string") {
    try { return JSON.parse(json.result); } catch { return { raw: json.result.slice(0, 300) }; }
  }
  return { http: status, stderr: String(json?.stderr || "").slice(0, 200) };
}

const UNLOCK_BODY = (url) => `
await page.goto(${JSON.stringify(url)}, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => null);
await page.waitForTimeout(1000);
let len = await page.evaluate(() => document.body ? document.body.innerText.length : 0).catch(() => 0);
if (len <= 1000) {
  const nav = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => null);
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('a, button')].find(e => /continue reading/i.test(e.textContent || ''));
    if (el) el.click();
  }).catch(() => {});
  await nav;
  for (let i = 0; i < 15; i++) {
    len = await page.evaluate(() => document.body ? document.body.innerText.length : 0).catch(() => 0);
    if (len > 1000) break;
    await page.waitForTimeout(1000);
  }
}
return JSON.stringify({ unlocked: len > 1000, len });
`;

// Items are { url, method?, body?, contentType? }: a POST item runs the
// site's own ajax call inside the session page (same-origin, cookies
// included) — ScribbleHub's whole-TOC admin-ajax call is the user.
const FETCH_BODY = (items, pacingMs = PACING_MS) => `
const items = ${JSON.stringify(items)};
const out = [];
for (const item of items) {
  const url = item.url;
  const t = Date.now();
  try {
    const f = await page.evaluate(async (it) => {
      const init = { credentials: 'include' };
      if (it.method && it.method !== 'GET') {
        init.method = it.method;
        if (it.body != null) init.body = it.body;
        if (it.contentType) init.headers = { 'Content-Type': it.contentType };
      }
      const r = await fetch(it.url, init);
      const text = await r.text();
      const wall = /quick check|security verification|browsing very quickly|just a moment/i.test(text.slice(0, 3000));
      return { status: r.status, wall, html: text };
    }, item);
    out.push({ url, status: f.status, wall: f.wall, html: f.html, ms: Date.now() - t });
  } catch (e) {
    out.push({ url, error: String(e).slice(0, 120), ms: Date.now() - t });
  }
  await page.waitForTimeout(${pacingMs});
}
return JSON.stringify(out);
`;

// --- per-host session manager ------------------------------------------------
const sessions = new Map(); // host -> session
const opening = new Map(); // host -> Promise<session> (dedupe parallel opens)

function blockedError(msg) {
  const e = new Error(msg);
  e.blocked = true;
  return e;
}

async function openSession(host, sampleUrl) {
  // Reserve headroom: a session costs scrape+unlock+time (~10+ credits)
  // before any chapter lands, so refuse near the cap instead of
  // overshooting it.
  if (capLeft() <= 25) {
    const e = new Error(`Firecrawl monthly credit cap (${CAP}) reached`);
    e.code = "FIRECRAWL_CAP";
    throw e;
  }
  // One bounded retry on a Firecrawl-side 5xx (indowebnovel.com scrapes
  // 500 intermittently, 2 Jan 2027): a single transient 500 used to kill
  // the whole job's route. Only 5xx retries — 4xx (auth/cap/bad URL)
  // would fail identically. Charge model: 5 credits per attempt that
  // returns a scrapeId (a session we can use); a failed attempt charges
  // 0 in our estimate. If Firecrawl bills failed enhanced scrapes, the
  // estimate undercounts by ≤5 per such failure — bounded by the one
  // retry, and the cap headroom above absorbs it.
  let status, json, scrapeId;
  for (let attempt = 0; attempt < 2; attempt++) {
    ({ status, json } = await api("POST", "/v2/scrape", {
      url: sampleUrl, formats: ["rawHtml"], proxy: "enhanced", waitFor: 5000, timeout: 90000,
    }));
    scrapeId = json?.data?.metadata?.scrapeId;
    if (scrapeId || status < 500 || attempt === 1) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  if (!scrapeId) throw blockedError(`Firecrawl scrape failed (HTTP ${status})`);
  charge(5, host, "scrape"); // enhanced-proxy scrape
  const sess = {
    host, scrapeId, createdAt: Date.now(), lastUsed: Date.now(),
    queue: [], flushing: false, closed: false, idleTimer: null,
  };
  let u;
  try {
    u = await interact(scrapeId, UNLOCK_BODY(sampleUrl));
  } catch {
    await closeSession(sess);
    throw blockedError("Firecrawl session could not unlock the site");
  }
  charge(2, host, "unlock");
  if (!u || !u.unlocked) {
    await closeSession(sess);
    throw blockedError("Firecrawl session could not unlock the site");
  }
  sessions.set(host, sess);
  return sess;
}

async function closeSession(sess) {
  if (!sess || sess.closed) return;
  sess.closed = true;
  if (!sess.flushing && sess.queue.length) {
    const pending = sess.queue.splice(0);
    for (const b of pending) b.reject(blockedError("Firecrawl session closed"));
  }
  if (sess.idleTimer) clearTimeout(sess.idleTimer);
  const secs = (Date.now() - sess.createdAt) / 1000;
  charge(Math.max(0, Math.round(secs / 30) - 2 - (sess.chargedTime || 0)), sess.host, "time"); // remainder
  if (sessions.get(sess.host) === sess) sessions.delete(sess.host);
  try { await api("DELETE", `/v2/scrape/${sess.scrapeId}/interact`); } catch { /* best effort */ }
}

function armIdleClose(sess) {
  if (sess.idleTimer) clearTimeout(sess.idleTimer);
  sess.idleTimer = setTimeout(() => { closeSession(sess).catch(() => {}); }, IDLE_CLOSE_MS);
  if (sess.idleTimer.unref) sess.idleTimer.unref();
}

async function flush(sess) {
  if (sess.flushing) return;
  sess.flushing = true;
  if (sess.idleTimer) { clearTimeout(sess.idleTimer); sess.idleTimer = null; }
  let inFlight = [];
  try {
    while (sess.queue.length && !sess.closed) {
      if (Date.now() - sess.createdAt > ROTATE_MS) {
        const pending = sess.queue.splice(0);
        inFlight = [];
        await closeSession(sess);
        const fresh = await openSession(sess.host, pending[0].url);
        fresh.queue.push(...pending);
        return flush(fresh);
      }
      const batch = sess.queue.splice(0, sess.host === "royalroad.com" ? 8 : 5);
      inFlight = batch;
      // Charge elapsed session time as we go so a restart cannot lose it.
      const elapsedCharge = Math.max(0, Math.round((Date.now() - sess.createdAt) / 30000) - 2 - (sess.chargedTime || 0));
      if (elapsedCharge > 0) { charge(elapsedCharge, sess.host, "time"); sess.chargedTime = (sess.chargedTime || 0) + elapsedCharge; }
      let results = await interact(sess.scrapeId, FETCH_BODY(batch.map((b) => ({ url: b.url, method: b.method, body: b.body, contentType: b.contentType })), sess.host === "royalroad.com" ? 600 : PACING_MS));
      sess.lastUsed = Date.now();
      if (!Array.isArray(results)) {
        // Session may have died (600 s cap / 502): reopen once and retry.
        if (batch.every((b) => (b.reopens || 0) >= 1)) {
          inFlight = [];
          for (const b of batch) b.reject(blockedError("Firecrawl session died repeatedly"));
          continue;
        }
        batch.forEach((b) => { b.reopens = (b.reopens || 0) + 1; });
        const pending = [...batch, ...sess.queue.splice(0)];
        inFlight = [];
        await closeSession(sess);
        const fresh = await openSession(sess.host, pending[0].url);
        fresh.queue.push(...pending);
        return flush(fresh);
      }
      inFlight = [];
      const byUrl = new Map(results.map((r) => [r.url, r]));
      noteFetches(sess.host, batch.length,
        batch.filter((b) => { const r = byUrl.get(b.url); return r && r.status === 200 && !r.wall && r.html; }).length);
      let needReunlock = false;
      for (const item of batch) {
        const r = byUrl.get(item.url);
        if (r && r.status === 200 && !r.wall && r.html) {
          item.resolve(r.html);
        } else if (r && (r.status === 404 || r.status === 410)) {
          const e = new Error(`HTTP ${r.status}`);
          e.status = r.status;
          item.reject(e);
        } else if (r && r.wall) {
          if ((item.attempts || 0) >= 2) {
            item.reject(blockedError("Site re-walled inside the Firecrawl session"));
          } else {
            needReunlock = true;
            item.retry = true;
            item.attempts = (item.attempts || 0) + 1;
          }
        } else {
          item.reject(blockedError(`Firecrawl fetch failed for ${item.url} (${r?.status || r?.error || "no result"})`));
        }
      }
      const retries = batch.filter((b) => b.retry);
      if (needReunlock && retries.length) {
        const u = await interact(sess.scrapeId, UNLOCK_BODY(retries[0].url));
        charge(2, sess.host, "reunlock");
        if (u && u.unlocked) {
          sess.queue.unshift(...retries.map((b) => ({ ...b, retry: false, attempts: b.attempts })));
        } else {
          for (const b of retries) b.reject(blockedError("Site re-walled inside the Firecrawl session"));
        }
      }
    }
  } catch (e) {
    const pending = [...inFlight, ...sess.queue.splice(0)];
    inFlight = [];
    for (const b of pending) b.reject(e);
  } finally {
    sess.flushing = false;
    if (!sess.closed) armIdleClose(sess);
  }
}

/**
 * Fetch one URL's HTML through the host's Firecrawl session.
 * Throws a `blocked` error when the wall holds or the cap is spent.
 */
// Plain scrape (enhanced proxy) for pages the session unlock cannot pass
// (webnovel catalog: body text stays under the unlock threshold while a
// waited scrape returns the full list — verified 22 Dec 2026).
export async function firecrawlScrapeHtml(url) {
  const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  if (!firecrawlHost(host)) throw blockedError(`Firecrawl route not enabled for ${host}`);
  if (capLeft() <= 0) throw blockedError("Monthly Firecrawl credit cap reached");
  const { status, json } = await api("POST", "/v2/scrape", {
    url, formats: ["html"], proxy: "enhanced", waitFor: 5000,
  });
  charge(5, host, "scrapeHtml");
  const html = json?.data?.html || "";
  if (status !== 200 || !html) throw blockedError(`Firecrawl scrape failed (${status})`);
  noteFetches(host, 1, 0); // a page fetched, not a session chapter
  return html;
}

export async function firecrawlFetchHtml(url, opts = {}) {
  const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  if (!firecrawlHost(host)) throw blockedError(`Firecrawl route not enabled for ${host}`);
  let sess = sessions.get(host);
  if (!sess || sess.closed) {
    if (!opening.has(host)) {
      opening.set(host, openSession(host, url).finally(() => opening.delete(host)));
    }
    sess = await opening.get(host);
  }
  return new Promise((resolve, reject) => {
    sess.queue.push({ url, method: opts.method, body: opts.body, contentType: opts.contentType, resolve, reject, retry: false });
    // Small coalescing delay so parallel chapter fetches batch together.
    setTimeout(() => { flush(sess).catch(() => {}); }, 300);
  });
}

// --- Royal Road temp-account cookie refresh (1 Jan 2027) -------------------
// User idea: instead of scraping every chapter through Firecrawl, log in
// ONCE through a Firecrawl browser session when the account cookie
// expires, extract the identity cookie into server memory, then fetch
// API TOC + chapter HTML directly (parallel, paced) until it expires
// again (~14 days). Credentials come from server env only
// (ROYALROAD_USERNAME / ROYALROAD_PASSWORD, set by the user in the
// host dashboard — never chat/code/git/logs). The password is sent
// only inside the Firecrawl interact payload to fill RR's own login
// form; the returned cookie is held in memory by the caller and is
// never logged or persisted. Login form verified live 1 Jan 2027:
// #email / #password / #remember + submit on /account/login.
export function royalRoadIdentityCookie(cookies) {
  if (!Array.isArray(cookies)) return { cookie: "", expiresAt: 0 };
  const c = cookies.find((x) => x && x.name === ".AspNetCore.Identity.Application" && x.value);
  if (!c) return { cookie: "", expiresAt: 0 };
  // Playwright expires = epoch seconds (-1 = session cookie). With
  // Remember-me checked this must be long-lived (~14 days verified
  // 1 Jan 2027); a session cookie means remember-me did not stick.
  const expiresAt = Number.isFinite(c.expires) && c.expires > 0 ? c.expires * 1000 : 0;
  return { cookie: `${c.name}=${c.value}`, expiresAt };
}

export async function firecrawlRoyalRoadLogin(username, password) {
  if (!KEY) throw blockedError("Firecrawl route unavailable for Royal Road login");
  // No cap for RR (user rule 2 Jan 2027): cookie refresh/login is
  // exempt from the Firecrawl cap and must never be blocked by it —
  // one ~7-credit login keeps ~14 days of direct fetching alive.
  // Charges below are metered as exemptCredits only.
  const { status, json } = await api("POST", "/v2/scrape", {
    url: "https://www.royalroad.com/account/login",
    formats: ["rawHtml"], proxy: "enhanced", waitFor: 5000, timeout: 90000,
  });
  const scrapeId = json?.data?.metadata?.scrapeId;
  if (!scrapeId) throw blockedError(`Firecrawl login scrape failed (HTTP ${status})`);
  charge(5, "royalroad.com", "rr-login", { exempt: true });
  try {
    const body = `
// Scrape already landed on the login page; a second goto + short
// navigation wait flaked 2/4 locally (1 Jan 2027). Fill directly.
await page.waitForSelector('#email', { timeout: 20000 });
await page.fill('#email', ${JSON.stringify(username)});
await page.fill('#password', ${JSON.stringify(password)});
// RR styles/hides the checkbox inside label.mt-checkbox: page.check()
// leaves it unchecked (verified live 1 Jan 2027), clicking its label
// checks it. Only click when unchecked so a pre-checked box is not
// toggled off, then verify before submit.
if (!(await page.isChecked('#remember').catch(() => false))) {
  await page.click('label[for=remember]');
}
const remembered = await page.isChecked('#remember').catch(() => false);
if (!remembered) throw new Error('remember-me not checked');
await page.click('form.form-login-details button[type=submit]');
await page.waitForFunction(() => !location.pathname.startsWith('/account/login'), null, { timeout: 30000 }).catch(() => null);
await page.waitForTimeout(1000);
const cookies = await page.context().cookies('https://www.royalroad.com');
return JSON.stringify({ cookies: cookies.map(c => ({ name: c.name, value: c.value, expires: c.expires })) });
`;
    const out = await interact(scrapeId, body);
    // Same rr-login event as the scrape above: credits only, no second
    // scrape/fetch count.
    charge(2, "royalroad.com", "rr-login", { scrapes: 0, fetch: false, exempt: true });
    const { cookie, expiresAt } = royalRoadIdentityCookie(out?.cookies);
    if (!cookie) throw blockedError("Royal Road login did not produce a session cookie");
    if (!expiresAt) throw blockedError("Royal Road login cookie is session-only (remember-me did not stick)");
    // Expiry date only — never the cookie value.
    console.log(`royalroad: session cookie refreshed, expires ${new Date(expiresAt).toISOString().slice(0, 10)}`);
    return { cookie, expiresAt };
  } finally {
    try { await api("DELETE", `/v2/scrape/${scrapeId}/interact`); } catch { /* best effort */ }
  }
}
