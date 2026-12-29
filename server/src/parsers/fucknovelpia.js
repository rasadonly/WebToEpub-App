// FuckNovelpia (fucknovelpia.com): English translations, free to read
// with no login (verified 29 Dec 2026: chapter 40 = 5,617 words, no
// premium/locked markers). Novel and search pages are anon-cached and
// answer datacenter IPs, but chapter.php sits behind a Cloudflare
// challenge (403 "Just a moment..."). There is no public API — the
// site JS only calls a notifications endpoint — and download.php
// redirects to a NovelFinder account login (official EPUBs within a
// daily account quota), so no account route is used.
//
// Conversion verdict (29 Dec 2026): NOT supported. A plain Firecrawl
// scrape navigation returned full prose, but the session in-page
// fetch — our chapter route — gets the site's explicit anti-ripper
// notice naming WebToEpub, so chapters cannot be converted without
// evading that block. The TOC parser stays (novel pages are public
// and the list is exact), the body parser throws the honest notice
// instead of shipping it as chapter text, and the domain is kept
// out of supportedDomains and the Firecrawl host list.
import { parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

export const FUCKNOVELPIA_BLOCKED =
  "FuckNovelpia blocks automated chapter extraction (it names WebToEpub explicitly) — read in the browser there, or sign in on the site to download its official EPUB within the daily account quota.";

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
  return fuckNovelpiaChapters(await smartGetText(tocUrl, 20000, 45000), tocUrl);
}

export async function bodyFuckNovelpia(chapterUrl) {
  // Fail fast with the honest notice. Trying anyway costs 3 attempts
  // x route ladder against the Cloudflare challenge, learns pacing
  // for the host, and blows the reader's 30 s cutoff (prod H12,
  // 29 Dec 2026) — for a block the site states explicitly.
  void chapterUrl;
  const err = new Error(FUCKNOVELPIA_BLOCKED);
  err.lockedChapter = true;
  throw err;
}
