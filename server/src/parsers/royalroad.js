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
import { firecrawlFetchHtml, firecrawlHost } from "../firecrawlSession.js";
import { extractChapterFromHtml } from "../fetch/generic.js";
import https from "node:https";
import zlib from "node:zlib";
import { UA } from "../fetch/http.js";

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
  if (!royalRoadFictionId(tocUrl)) return null;
  return royalRoadParseMeta((await royalRoadFictionHtml(tocUrl)).html);
}

export async function tocRoyalRoad(tocUrl) {
  if (!royalRoadFictionId(tocUrl)) {
    const e = new Error("Paste a Royal Road fiction link (royalroad.com/fiction/<id>/...) to convert a book.");
    e.blocked = true;
    throw e;
  }
  const { html, tail } = await royalRoadFictionHtml(tocUrl);
  const items = [...royalRoadParseChapters(html), ...(tail || [])];
  if (!items.length) {
    const e = new Error("Royal Road returned no free chapter list for this fiction.");
    e.blocked = true;
    throw e;
  }
  return items;
}

// Chapter body straight through the session route — direct routes
// always 403, so the generic ladder would only waste time/credits.
export async function bodyRoyalRoad(chapterUrl) {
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
