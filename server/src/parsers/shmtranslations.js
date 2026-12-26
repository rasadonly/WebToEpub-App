// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- SHMTranslations (shmtranslations.com): the (large) series page links
// every chapter post; harvest the dated /chapter-{N}-… links, deduped by
// path (hrefs mix www and bare hosts).
export async function tocShmTranslations(startUrl) {
  const html = await smartGetText(startUrl);
  const byPath = new Map();
  for (const item of regexLinks(html, startUrl, /\/chapter-/)) {
    const p = new URL(item.url).pathname;
    if (/\/chapter-\d+/.test(p) && !byPath.has(p)) byPath.set(p, item);
  }
  const num = (x) => parseInt(new URL(x.url).pathname.match(/chapter-(\d+)/)?.[1] || '0', 10);
  return [...byPath.values()].sort((a, b) => num(a) - num(b));
}
