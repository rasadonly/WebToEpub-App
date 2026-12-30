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
import { firecrawlFetchHtml, firecrawlHost } from "../firecrawlSession.js";
import { extractChapterFromHtml } from "../fetch/generic.js";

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

export async function tocRoyalRoad(tocUrl) {
  if (!royalRoadFictionId(tocUrl)) {
    const e = new Error("Paste a Royal Road fiction link (royalroad.com/fiction/<id>/...) to convert a book.");
    e.blocked = true;
    throw e;
  }
  if (!firecrawlHost("royalroad.com")) {
    const e = new Error(
      "Royal Road blocks chapter downloads from the server and the browser-session route is unavailable right now — please try again later."
    );
    e.blocked = true;
    throw e;
  }
  // Fiction URL without any /chapter/... tail: the embedded list
  // lives on the fiction page itself.
  const u = new URL(tocUrl);
  const fictionUrl = `https://www.royalroad.com/fiction/${royalRoadFictionId(tocUrl)}`;
  void u;
  const html = await firecrawlFetchHtml(fictionUrl);
  const items = royalRoadParseChapters(html);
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
