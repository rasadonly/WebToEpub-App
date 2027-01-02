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
// Cost control: estimated credits (1 per scrape + ~1 per 30 s of session
// time, measured 2026-12-21) are counted against a monthly cap persisted in
// JOB_STATE_DIR. At the cap the route refuses honestly instead of spending.

import fs from "node:fs";
import path from "node:path";

const API = "https://api.firecrawl.dev";
const KEY = (process.env.FIRECRAWL_API_KEY || "").trim();
const CAP = Number.isFinite(Number(process.env.FIRECRAWL_CREDIT_CAP)) && Number(process.env.FIRECRAWL_CREDIT_CAP) > 0 ? Number(process.env.FIRECRAWL_CREDIT_CAP) : 900;
const PACING_MS = Number.isFinite(Number(process.env.FIRECRAWL_PACING_MS)) && Number(process.env.FIRECRAWL_PACING_MS) >= 0 ? Number(process.env.FIRECRAWL_PACING_MS) : 4000;
const ROTATE_MS = 9 * 60 * 1000;
const IDLE_CLOSE_MS = 10 * 60 * 1000;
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
const DEFAULT_HOSTS = ["shanghaifantasy.com", "fanfiction.net", "trxs.cc", "fanmtl.com", "fannovel.com", "fannovels.com", "fansmtl.com", "novelcool.com", "alicesw.com", "crushnovelpo.blog", "crushread.com", "royalroad.com", "indowebnovel.com", "indowebnovel.id"];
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
const stateDir = process.env.JOB_STATE_DIR || "/tmp";
const creditFile = path.join(stateDir, "firecrawl-credits.json");
let creditState = { month: "", credits: 0 };
try {
  const parsed = JSON.parse(fs.readFileSync(creditFile, "utf8"));
  if (parsed && typeof parsed.month === "string" && Number.isFinite(parsed.credits)) creditState = parsed;
} catch { /* first run */ }

function monthKey() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function charge(credits) {
  const m = monthKey();
  if (creditState.month !== m) creditState = { month: m, credits: 0 };
  creditState.credits += credits;
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    const tmp = creditFile + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(creditState));
    fs.renameSync(tmp, creditFile);
  } catch { /* accounting must never break fetching */ }
}

function capLeft() {
  if (creditState.month !== monthKey()) return CAP;
  return CAP - creditState.credits;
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

const FETCH_BODY = (urls, pacingMs = PACING_MS) => `
const urls = ${JSON.stringify(urls)};
const out = [];
for (const url of urls) {
  const t = Date.now();
  try {
    const f = await page.evaluate(async (u) => {
      const r = await fetch(u, { credentials: 'include' });
      const text = await r.text();
      const wall = /quick check|security verification|browsing very quickly|just a moment/i.test(text.slice(0, 3000));
      return { status: r.status, wall, html: text };
    }, url);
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
  const { status, json } = await api("POST", "/v2/scrape", {
    url: sampleUrl, formats: ["rawHtml"], proxy: "enhanced", waitFor: 5000, timeout: 90000,
  });
  const scrapeId = json?.data?.metadata?.scrapeId;
  if (!scrapeId) throw blockedError(`Firecrawl scrape failed (HTTP ${status})`);
  charge(5); // enhanced-proxy scrape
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
  charge(2);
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
  charge(Math.max(0, Math.round(secs / 30) - 2 - (sess.chargedTime || 0))); // remainder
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
      if (elapsedCharge > 0) { charge(elapsedCharge); sess.chargedTime = (sess.chargedTime || 0) + elapsedCharge; }
      let results = await interact(sess.scrapeId, FETCH_BODY(batch.map((b) => b.url), sess.host === "royalroad.com" ? 600 : PACING_MS));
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
        charge(2);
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
  charge(5);
  const html = json?.data?.html || "";
  if (status !== 200 || !html) throw blockedError(`Firecrawl scrape failed (${status})`);
  return html;
}

export async function firecrawlFetchHtml(url) {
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
    sess.queue.push({ url, resolve, reject, retry: false });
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
  if (capLeft() <= 25) {
    const e = new Error(`Firecrawl monthly credit cap (${CAP}) reached`);
    e.code = "FIRECRAWL_CAP";
    throw e;
  }
  const { status, json } = await api("POST", "/v2/scrape", {
    url: "https://www.royalroad.com/account/login",
    formats: ["rawHtml"], proxy: "enhanced", waitFor: 5000, timeout: 90000,
  });
  const scrapeId = json?.data?.metadata?.scrapeId;
  if (!scrapeId) throw blockedError(`Firecrawl login scrape failed (HTTP ${status})`);
  charge(5);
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
    charge(2);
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
