// FuckNovelpia (fucknovelpia.com): English translations, free to read
// with no login (verified 29 Dec 2026: chapter 40 = 5,617 words, no
// premium/locked markers). Novel and search pages are anon-cached and
// answer datacenter IPs, but chapter.php sits behind a Cloudflare
// challenge (403 "Just a moment..."), so chapters go through the
// Firecrawl session route (host listed in firecrawlSession.js). There
// is no public API — the site JS only calls a notifications endpoint —
// and download.php redirects to a NovelFinder account login, so no
// account route is used. Chapter prose is clean server-rendered HTML
// inside #reader (h2.chapter-title + <p> only).
import { parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";
import { bodyGeneric } from "../fetch/generic.js";
import { firecrawlFetchHtml } from "../firecrawlSession.js";

export function fuckNovelpiaChapters(html, tocUrl) {
  const doc = parseHtml(html);
  const byNum = new Map();
  for (const a of doc.querySelectorAll('a[href*="chapter.php"]')) {
    const href = a.getAttribute("href") || "";
    const m = href.match(/chapter\.php\?hash=([a-f0-9]+)&(?:amp;)?ch=(\d+)/i);
    if (!m) continue;
    const num = Number(m[2]);
    if (!Number.isFinite(num) || byNum.has(num)) continue;
    byNum.set(num, {
      url: new URL(`/chapter.php?hash=${m[1]}&ch=${m[2]}`, tocUrl).href,
      title: `Chapter ${num}`,
    });
  }
  return [...byNum.entries()].sort((a, b) => a[0] - b[0]).map(([, item]) => item);
}

export async function tocFuckNovelpia(tocUrl) {
  try {
    const items = fuckNovelpiaChapters(await smartGetText(tocUrl, 20000, 45000), tocUrl);
    if (items.length) return items;
  } catch (e) {
    if (!e?.blocked) throw e;
  }
  // Novel page walled on this egress too: same list via Firecrawl.
  return fuckNovelpiaChapters(await firecrawlFetchHtml(tocUrl), tocUrl);
}

export async function bodyFuckNovelpia(chapterUrl) {
  // Direct attempt first (works if the wall ever cools); a blocked
  // error propagates so fetcher.js routes to the Firecrawl session,
  // whose extraction picks the same #reader prose.
  return bodyGeneric(chapterUrl, "#reader");
}
