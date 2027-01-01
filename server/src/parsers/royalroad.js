// Royal Road (royalroad.com) via the Firecrawl session route
// (30 Dec 2026 deep inspection). No direct/single-fetch whole-book
// route exists: fiction + chapter pages 403 "Just a moment..." on
// every datacenter route, there is no official API/print/export, and
// the syndication RSS (?count=100 max) carries only ~2,000-char
// excerpts ending in "(...)", newest 100 — not chapter text.
// Firecrawl's browser egress passes the wall (verified live 30 Dec
// 2026, Mother of Learning fiction + chapter 1, both 200, no wall).
//
// The fiction page embeds the complete chapter list as
// window.chapters = [{id, volumeId, title, slug, date, order,
// visible, subscriptionTiers, doesNotRollOver, isUnlocked,
// hiddenCount, url}] — 109 entries for Mother of Learning, while the
// rendered HTML only links the first 20. Paid/advance chapters carry
// subscriptionTiers and isUnlocked:false, so premium exclusion is
// exact: only visible, unlocked, tier-free chapters are listed.
// Chapter bodies live in .chapter-inner.chapter-content.
//
// Cheaper route first (30 Dec 2026 workaround check): Wayback Machine
// snapshots. Mother of Learning: fiction snapshot 5 Dec 2026 carries
// the full 109-chapter window.chapters, and 107/109 chapter snapshots
// exist (2026 captures, ~2-3s each, free). Staleness is the risk for
// ongoing fictions (Azarinth Healer snapshot lagged RSS by 2 chapters),
// so a Wayback TOC is only trusted when the live syndication RSS
// (direct 200, newest 100 chapter ids) contains no chapter id missing
// from the snapshot; otherwise Firecrawl. Chapter bodies try Wayback
// first and fall back to Firecrawl per missing/flaky snapshot —
// expected Firecrawl spend drops from ~25 credits/book to ~0-1.
// Google cache is dead, Bing cache 400s, archive.today has no RR
// snapshot, r.jina.ai hits the same 403, royalroadl 301s into the
// wall, AMP/print params 403, RSS descriptions are excerpts only,
// and mirrors (novelbin etc.) are unofficial — none implemented.
//
// API-first (1 Jan 2027, user-found): GET api.royalroad.com/v1/
// fiction/{id} is public JSON (title/authorInfo/cover/description/
// status + complete chapters[{id,title,isEarlyAccess,isUnlocked,
// isExclusiveChapter,visible,order,published}]; verified 109082 =
// 1129 ch, 21220 = 109 ch, 17731 = 1 ch, all complete, no rate-limit
// headers). No chapter-content route exists (16 candidate shapes
// 404 with a valid session; /v1/fiction/chapter is just the fiction
// route with id="chapter"), and no search route. BUT the API host
// sits behind the same Cloudflare wall: datacenter egress (VM,
// Heroku via /api/proxy, all public proxies) gets 403 "Just a
// moment..." with any UA; residential/crawler egress and Firecrawl
// scrape get 200. A logged-in .AspNetCore.Identity.Application
// cookie alone also passes (fiction + chapter HTML + API, ~0.2-0.8s)
// — that is a personal account session (expires ~14 days), so it is
// NOT deployed: ROYALROAD_COOKIE / USERNAME+PASSWORD env (temp account,
// user-approved 1 Jan 2027) with Firecrawl-login cookie refresh. Without it the API attempt
// fails fast and a global 30-min negative cache keeps prod on the
// Wayback/RSS/Firecrawl route below at ~zero added cost; with any
// working egress/cookie the API gives exact TOC/meta + paid flags.
import { firecrawlFetchHtml, firecrawlHost, firecrawlRoyalRoadLogin } from "../firecrawlSession.js";
import { createRoyalRoadCookieStore, rrCookieNeedsRefresh, rrCookieUsable } from "../royalRoadCookieStore.js";
import { extractChapterFromHtml } from "../fetch/generic.js";
import https from "node:https";
import zlib from "node:zlib";
import { UA } from "../fetch/http.js";

// --- API route -------------------------------------------------------
// Temp-account session (user decision 1 Jan 2027): cookie from env
// ROYALROAD_COOKIE, or auto-refreshed by logging in ONCE through a
// Firecrawl browser session with env ROYALROAD_USERNAME/PASSWORD
// (set by user in host dashboard only; Secure Vault logins cannot be
// read by the server). Cookie lives in memory only, never logged or
// persisted encrypted in Supabase (royalRoadCookieStore.js); refresh
// 3 days before expiry or on 403/session-invalid, direct
// API+HTML meanwhile, Wayback/Firecrawl fallback unchanged. Paid
// exclusion stays exact regardless of account state.
let rrCookie = (process.env.ROYALROAD_COOKIE || "").trim();
let rrCookieExpiresAt = 0; // env cookie: unknown expiry, validated by use
let rrLoadedFromStore = false;
let rrLoadPromise = null;
let rrLoginPromise = null;
const RR_USER = (process.env.ROYALROAD_USERNAME || "").trim();
const RR_PASS = process.env.ROYALROAD_PASSWORD || "";
const rrStore = createRoyalRoadCookieStore();

// Concurrent callers share ONE in-flight load. The old boolean flag
// was set before the await, so a second caller (meta + TOC race on
// every cold book) saw "loaded" with no cookie yet, fetched the API
// cookieless, took the Cloudflare 403, poisoned the 30-min negative
// cache and fell back to slow Wayback/Firecrawl — Mother of Learning
// TOC 504'd at 24s twice on 1 Jan 2027 while the ongoing book (which
// warmed the cookie first) answered in <1s. Pure for tests.
export function createOnceLoader(fn) {
  let promise = null;
  return () => {
    if (!promise) promise = Promise.resolve().then(fn);
    return promise;
  };
}

const rrLoadStoredCookieOnce = createOnceLoader(async () => {
  const stored = await rrStore.load().catch(() => null);
  if (stored?.cookie && rrCookieUsable(stored.expiresAt)) {
    rrCookie = stored.cookie; rrCookieExpiresAt = stored.expiresAt;
    console.log(`royalroad: cached session cookie loaded, expires ${new Date(stored.expiresAt).toISOString().slice(0, 10)}`);
  }
});

async function rrLoadStoredCookie() {
  if (rrLoadedFromStore || !rrStore.configured) return;
  if (!rrLoadPromise) {
    rrLoadPromise = rrLoadStoredCookieOnce().finally(() => { rrLoadedFromStore = true; });
  }
  await rrLoadPromise;
}

async function rrRefreshCookie() {
  // Cross-instance single-flight: only the lock holder logs in.
  const claimed = await rrStore.claimRefresh().catch(() => false);
  if (!claimed) {
    // Another instance is refreshing. Keep using the current cookie
    // while it is still valid; if it is dead, poll the store briefly
    // for the winner's fresh cookie instead of logging in ourselves.
    if (rrCookie && rrCookieUsable(rrCookieExpiresAt)) return rrCookie;
    for (let i = 0; i < 18; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      const stored = await rrStore.load().catch(() => null);
      if (stored?.cookie && rrCookieUsable(stored.expiresAt) && stored.cookie !== rrCookie) {
        rrCookie = stored.cookie; rrCookieExpiresAt = stored.expiresAt; apiBlockedUntil = 0;
        return rrCookie;
      }
    }
    return "";
  }
  try {
    const { cookie, expiresAt } = await firecrawlRoyalRoadLogin(RR_USER, RR_PASS);
    rrCookie = cookie; rrCookieExpiresAt = expiresAt || 0; apiBlockedUntil = 0;
    if (expiresAt) await rrStore.save(cookie, expiresAt).catch(() => false);
    else await rrStore.release();
    return cookie;
  } catch (e) {
    await rrStore.release();
    throw e;
  }
}

async function rrEnsureCookie(force = false) {
  await rrLoadStoredCookie();
  if (!force && rrCookie && !rrCookieNeedsRefresh(rrCookieExpiresAt)) return rrCookie;
  if (!force && rrCookie && !rrCookieExpiresAt) return rrCookie; // env cookie, no known expiry
  if (!RR_USER || !RR_PASS) return rrCookieUsable(rrCookieExpiresAt) || !rrCookieExpiresAt ? rrCookie : "";
  if (!rrLoginPromise) {
    rrLoginPromise = rrRefreshCookie().finally(() => { rrLoginPromise = null; });
  }
  try { return await rrLoginPromise; }
  catch { return rrCookieUsable(rrCookieExpiresAt) ? rrCookie : ""; }
}
function rrDropCookie() { rrCookie = ""; rrCookieExpiresAt = 0; rrLoadedFromStore = true; }

// Pure API parse: {meta, items} with paid exclusion exact — only
// visible && unlocked && !earlyAccess && !exclusive chapters list.
// Chapter URL uses the /fiction/chapter/{id} redirector form (same
// as RSS items; canonical slug is unknown to the API payload).
export function royalRoadApiParse(json) {
  if (!json || typeof json !== "object" || !Array.isArray(json.chapters)) return null;
  const items = json.chapters
    .filter(
      (c) =>
        c &&
        Number.isFinite(Number(c.id)) &&
        c.visible === true &&
        c.isUnlocked === true &&
        c.isEarlyAccess !== true &&
        c.isExclusiveChapter !== true
    )
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((c) => ({
      url: `https://www.royalroad.com/fiction/chapter/${c.id}`,
      title: String(c.title || "").trim() || `Chapter ${c.id}`,
    }));
  const description = String(json.description || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return {
    meta: {
      title: String(json.title || "").trim(),
      author: String(json.authorInfo?.username || "").trim(),
      cover: String(json.cover || ""),
      description,
    },
    items,
    totalChapters: json.chapters.length,
  };
}

const apiCache = new Map(); // fictionId -> {ts, parsed}
const apiInflight = new Map(); // fictionId -> promise (meta + TOC share one fetch)
let apiBlockedUntil = 0; // global: the CF wall is IP-level, not per-fiction

async function royalRoadApiFiction(id, retried = false) {
  if (!retried && apiInflight.has(id)) return apiInflight.get(id);
  const promise = royalRoadApiFictionInner(id, retried);
  if (!retried) {
    apiInflight.set(id, promise);
    promise.finally(() => { if (apiInflight.get(id) === promise) apiInflight.delete(id); }).catch(() => {});
  }
  return promise;
}

async function royalRoadApiFictionInner(id, retried = false) {
  const hit = apiCache.get(id);
  if (hit && Date.now() - hit.ts < 10 * 60 * 1000) return hit.parsed;
  const cookie = await rrEnsureCookie().catch(() => "");
  if (!cookie && Date.now() < apiBlockedUntil) throw new Error("Royal Road API walled (negative cache)");
  let res;
  try {
    res = await fetch(`https://api.royalroad.com/v1/fiction/${id}`, {
      headers: {
        "User-Agent": UA,
        Accept: "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    apiBlockedUntil = Date.now() + 5 * 60 * 1000;
    throw e;
  }
  if (!res.ok) {
    if (res.status === 403 && cookie && !retried && RR_USER && RR_PASS) {
      rrDropCookie();
      await rrEnsureCookie(true).catch(() => "");
      if (rrCookie) return royalRoadApiFiction(id, true);
    }
    // 403 = Cloudflare wall on this egress; don't re-probe per book.
    apiBlockedUntil = Date.now() + (res.status === 403 ? 30 : 5) * 60 * 1000;
    throw new Error(`Royal Road API HTTP ${res.status}`);
  }
  const parsed = royalRoadApiParse(await res.json().catch(() => null));
  if (!parsed || !parsed.items.length) throw new Error("Royal Road API returned no free chapters");
  apiBlockedUntil = 0;
  apiCache.set(id, { ts: Date.now(), parsed });
  if (apiCache.size > 6) apiCache.delete(apiCache.keys().next().value);
  return parsed;
}

export function royalRoadFictionId(url) {
  let u;
  try {
    u = new URL(String(url || ""));
  } catch {
    return null;
  }
  if (!/(^|\.)royalroadl?\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/\/fiction\/(\d+)(?:\/|$)/);
  return m ? m[1] : null;
}

// Parse window.chapters out of a fiction page. Pure for tests.
// Returns [{url, title}] free chapters only, in site order.
export function royalRoadParseChapters(html) {
  const m = String(html || "").match(/window\.chapters\s*=\s*(\[[\s\S]*?\]);/);
  if (!m) return [];
  let chapters;
  try {
    chapters = JSON.parse(m[1]);
  } catch {
    return [];
  }
  if (!Array.isArray(chapters)) return [];
  return chapters
    .filter(
      (c) =>
        c &&
        c.url &&
        c.visible !== 0 &&
        c.isUnlocked !== false &&
        !(Array.isArray(c.subscriptionTiers) && c.subscriptionTiers.length)
    )
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((c) => ({
      url: new URL(c.url, "https://www.royalroad.com").href,
      title: String(c.title || "").trim() || `Chapter ${c.id}`,
    }));
}

// All chapter ids in window.chapters (paid/hidden included) — the
// freshness check compares RSS ids against the complete snapshot list.
export function royalRoadParseChapterIds(html) {
  const m = String(html || "").match(/window\.chapters\s*=\s*(\[[\s\S]*?\]);/);
  if (!m) return [];
  try {
    const chapters = JSON.parse(m[1]);
    return Array.isArray(chapters) ? chapters.map((c) => String(c?.id ?? "")).filter(Boolean) : [];
  } catch {
    return [];
  }
}

// Chapter ids from the syndication RSS (guid = chapter id). Pure.
export function royalRoadParseRssIds(xml) {
  return [...String(xml || "").matchAll(/<guid[^>]*>(\d+)<\/guid>/g)].map((m) => m[1]);
}

// A Wayback TOC is fresh only if every RSS chapter id is already in
// the snapshot. Pure for tests.
export function royalRoadWaybackFresh(snapshotIds, rssIds) {
  if (!snapshotIds.length || !rssIds.length) return false;
  const have = new Set(snapshotIds.map(String));
  return rssIds.every((id) => have.has(String(id)));
}

// RSS items newest-first: {id, title, url}. Pure.
export function royalRoadParseRssItems(xml) {
  return [...String(xml || "").matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const body = m[1];
    const id = (body.match(/<guid[^>]*>(\d+)<\/guid>/) || [])[1] || "";
    const title = ((body.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "")
      .replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").trim();
    const link = ((body.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || "").trim();
    return { id, title, url: link || (id ? `https://www.royalroad.com/fiction/chapter/${id}` : "") };
  }).filter((i) => i.id && i.url);
}

// Stale Wayback TOC + live RSS: when the RSS window overlaps the
// snapshot (its oldest item is already in the snapshot), every
// missing RSS chapter is a contiguous newer tail — append it instead
// of paying a Firecrawl session fetch for the whole fiction page
// (1 Jan 2027: stale-snapshot TOC queued behind chapter batches in
// the shared session and 504'd past 180s). No overlap = gap of >100
// chapters or a stubbed middle — return null, caller uses Firecrawl.
// RSS only lists public chapters, so paid exclusion is preserved.
// Pure for tests.
export function royalRoadMergeRssTail(snapshotIds, rssItems) {
  if (!snapshotIds.length || !rssItems.length) return null;
  const have = new Set(snapshotIds.map(String));
  const oldest = rssItems[rssItems.length - 1];
  if (!have.has(String(oldest.id))) return null;
  return rssItems.filter((i) => !have.has(String(i.id))).reverse()
    .map((i) => ({ url: i.url, title: i.title || `Chapter ${i.id}` }));
}

// Wayback 429s Node's fetch (undici) from datacenter IPs while plain
// https gets through (verified 30 Dec 2026: fetch 429 x5, https 302).
// Host-locked redirect following, gzip decoded, size capped.
function waybackHttps(url, hops = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { "User-Agent": "Mozilla/5.0", "Accept-Encoding": "gzip" }, timeout: 30000 },
      (res) => {
        const loc = res.headers.location;
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && loc && hops < 5) {
          res.resume();
          const next = new URL(loc, url);
          if (next.hostname !== "web.archive.org") return reject(new Error("wayback redirect off-host"));
          return resolve(waybackHttps(next.href, hops + 1));
        }
        let stream = res;
        if (res.headers["content-encoding"] === "gzip") stream = res.pipe(zlib.createGunzip());
        let data = "";
        stream.on("data", (c) => {
          data += c;
          if (data.length > 5_000_000) req.destroy(new Error("wayback response too large"));
        });
        stream.on("end", () =>
          res.statusCode >= 200 && res.statusCode < 300
            ? resolve(data)
            : reject(new Error(`HTTP ${res.statusCode}`))
        );
        stream.on("error", reject);
      }
    );
    req.on("timeout", () => req.destroy(new Error("wayback timeout")));
    req.on("error", reject);
  });
}

// Wayback rate-limits bursts (429 observed 30 Dec 2026 after ~110
// availability probes). Tampermonkey comparison same day: the popular
// Royal Road Download Button userscript fetches chapters sequentially
// with NO delay from the user's own IP — a server cannot copy that
// (datacenter IP + shared across users). Instead: 4 parallel lanes
// with a 250ms global start gap (measured 1 Jan 2027: 24 chapter
// snapshots in ~11s, no 429; the old 2-lane/600ms lane took ~46s), and any 429 pushes
// the global start clock out 5s so both lanes cool down together.
// Retry backoff per fetch before giving up to Firecrawl fallback.
// Pure scheduler exported for tests.
export function createWaybackLane({ lanes = 4, gapMs = 250, cooldownMs = 5000 } = {}) {
  let active = 0;
  let nextStart = 0;
  const queue = [];
  const pump = () => {
    while (active < lanes && queue.length) {
      const job = queue.shift();
      active++;
      (async () => {
        const wait = Math.max(0, nextStart - Date.now());
        nextStart = Math.max(Date.now(), nextStart) + gapMs;
        if (wait) await new Promise((r) => setTimeout(r, wait));
        try {
          job.resolve(await job.fn());
        } catch (e) {
          if (/429/.test(String(e?.message || e))) {
            nextStart = Math.max(nextStart, Date.now() + cooldownMs);
          }
          job.reject(e);
        } finally {
          active--;
          pump();
        }
      })();
    }
  };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); pump(); });
}
const waybackLane = createWaybackLane();
function waybackFetch(url) {
  return waybackLane(async () => {
    // Wayback is flaky under load (429 + empty replies, ~40% failure
    // observed 30 Dec 2026): retry with backoff before giving up to
    // the Firecrawl fallback.
    let lastErr;
    for (const backoff of [0, 1500, 4000]) {
      if (backoff) await new Promise((r) => setTimeout(r, backoff));
      try {
        return await waybackHttps(url);
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr;
  });
}

// Latest Wayback snapshot (raw, id_ form) for a URL, or null.
async function waybackHtml(url) {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const html = await waybackFetch(`https://web.archive.org/web/${stamp}id_/${url}`);
  return html.includes("window.chapters") || html.includes("chapter-inner") ? html : null;
}

async function royalRoadWaybackFictionHtml(tocUrl, id) {
  const clean = String(tocUrl).split("?")[0];
  const html = await waybackHtml(clean);
  if (!html) return null;
  const snapshotIds = royalRoadParseChapterIds(html);
  if (!snapshotIds.length) return null;
  // Fixed host + numeric id; plain fetch (guardedFetch's DNS check
  // rejects royalroad.com in some environments).
  const rssRes = await fetch(`https://www.royalroad.com/fiction/syndication/${id}?count=100`, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(15000),
  });
  if (!rssRes.ok) return null;
  const rss = await rssRes.text();
  if (royalRoadWaybackFresh(snapshotIds, royalRoadParseRssIds(rss))) return { html, tail: [] };
  const tail = royalRoadMergeRssTail(snapshotIds, royalRoadParseRssItems(rss));
  return tail ? { html, tail } : null;
}

// Fiction-page HTML shared by TOC + meta (one session fetch).
const fictionCache = new Map();
async function royalRoadFictionHtml(tocUrl) {
  const id = royalRoadFictionId(tocUrl);
  const hit = fictionCache.get(id);
  if (hit && Date.now() - hit.ts < 10 * 60 * 1000) return hit;
  let entry = null;
  try {
    entry = await royalRoadWaybackFictionHtml(tocUrl, id);
  } catch { /* Wayback/RSS flaky — Firecrawl below */ }
  if (!entry) entry = { html: await firecrawlFetchHtml(`https://www.royalroad.com/fiction/${id}`), tail: [] };
  entry.ts = Date.now();
  fictionCache.set(id, entry);
  if (fictionCache.size > 6) fictionCache.delete(fictionCache.keys().next().value);
  return entry;
}

const metaContent = (html, prop) => {
  const m = String(html || "").match(
    new RegExp(`property="${prop}" content="([^"]*)"`)
  );
  return m ? m[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').trim() : "";
};

// Pure meta parse: og tags + author profile link.
export function royalRoadParseMeta(html) {
  const titleTag = (String(html || "").match(/<title>([^<]*)<\/title>/) || [])[1] || "";
  const author = (String(html || "").match(/\/profile\/\d+"[^>]*>([^<]+)</) || [])[1] || "";
  return {
    title: metaContent(html, "og:title") || titleTag.replace(/\s*\|\s*Royal Road\s*$/i, "").trim(),
    author: author.trim(),
    cover: metaContent(html, "og:image"),
    description: metaContent(html, "og:description"),
  };
}

export async function royalRoadMeta(tocUrl) {
  const id = royalRoadFictionId(tocUrl);
  if (!id) return null;
  try {
    const { meta } = await royalRoadApiFiction(id);
    if (meta.title) return meta;
  } catch { /* API walled on this egress — Wayback/Firecrawl below */ }
  return royalRoadParseMeta((await royalRoadFictionHtml(tocUrl)).html);
}

export async function tocRoyalRoad(tocUrl) {
  if (!royalRoadFictionId(tocUrl)) {
    const e = new Error("Paste a Royal Road fiction link (royalroad.com/fiction/<id>/...) to convert a book.");
    e.blocked = true;
    throw e;
  }
  try {
    const { items } = await royalRoadApiFiction(royalRoadFictionId(tocUrl));
    if (items.length) return items;
  } catch { /* API walled on this egress — Wayback/Firecrawl below */ }
  const { html, tail } = await royalRoadFictionHtml(tocUrl);
  const items = [...royalRoadParseChapters(html), ...(tail || [])];
  if (!items.length) {
    const e = new Error("Royal Road returned no free chapter list for this fiction.");
    e.blocked = true;
    throw e;
  }
  return items;
}

// Chapter body: no API content route exists. Direct www fetch only
// when ROYALROAD_COOKIE is configured (verified ~0.6s, chapter-inner
// present; without a session cookie datacenter egress always 403s).
// Otherwise Wayback snapshot, then the Firecrawl session route.
// Direct chapter lane: 4 parallel, 150ms global start gap — fast
// (~0.6s/chapter measured) without hammering the temp account.
const rrDirectLane = (() => {
  let active = 0, nextStart = 0; const queue = [];
  const pump = () => {
    while (active < 4 && queue.length) {
      const job = queue.shift(); active++;
      (async () => {
        const wait = Math.max(0, nextStart - Date.now());
        nextStart = Math.max(Date.now(), nextStart) + 150;
        if (wait) await new Promise((r) => setTimeout(r, wait));
        try { job.resolve(await job.fn()); } catch (e) { job.reject(e); }
        finally { active--; pump(); }
      })();
    }
  };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); pump(); });
})();

async function rrDirectChapter(chapterUrl, retried = false) {
  const cookie = await rrEnsureCookie().catch(() => "");
  if (!cookie) return null;
  const res = await rrDirectLane(() => fetch(chapterUrl, {
    headers: { "User-Agent": UA, Accept: "text/html", Cookie: cookie },
    signal: AbortSignal.timeout(20000),
  }));
  if (res.status === 403 && !retried && RR_USER && RR_PASS) {
    rrDropCookie();
    await rrEnsureCookie(true).catch(() => "");
    if (rrCookie) return rrDirectChapter(chapterUrl, true);
    return null;
  }
  if (!res.ok) return null;
  const out = extractChapterFromHtml(await res.text(), chapterUrl, "royalroad", "");
  return out && out.replace(/<[^>]+>/g, "").trim().length >= 200 ? out : null;
}

export async function bodyRoyalRoad(chapterUrl) {
  try {
    const direct = await rrDirectChapter(chapterUrl);
    if (direct) return direct;
  } catch { /* cookie stale/walled — Wayback/Firecrawl below */ }
  try {
    const archived = await waybackHtml(chapterUrl);
    if (archived) {
      const out = extractChapterFromHtml(archived, chapterUrl, "royalroad", "");
      if (out && out.replace(/<[^>]+>/g, "").trim().length >= 200) return out;
    }
  } catch { /* missing/flaky snapshot — Firecrawl below */ }
  if (!firecrawlHost("royalroad.com")) {
    const e = new Error(
      "Royal Road blocks chapter downloads from the server and the browser-session route is unavailable right now — please try again later."
    );
    e.blocked = true;
    throw e;
  }
  const html = await firecrawlFetchHtml(chapterUrl);
  const out = extractChapterFromHtml(html, chapterUrl, "royalroad", "");
  if (!out || out.replace(/<[^>]+>/g, "").trim().length < 20) {
    const e = new Error("Royal Road returned no readable chapter text (it may be a paid/advance chapter).");
    e.blocked = true;
    throw e;
  }
  return out;
}
