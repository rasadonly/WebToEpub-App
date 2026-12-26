// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom } from "../fetch/generic.js";
import { smartGetText } from "../fetch/http.js";

// --- LunoxScans (lunoxscans.com): a Madara-based novel site whose chapter
// list is custom markup (a.lunox-chapter-item, newest first). The generic
// TOC picks up the series page itself as a bogus first chapter and keeps
// the date inside each title, so use the site's own list: the
// .lunox-chapter-name span is the clean title, and href="#" entries are
// locked (premium) chapters with no URL (linksFrom already skips those).
// Chapter text comes from the generic parser (.reading-content).
const CHAPTER = /\/chapter-(\d+(?:[-.]\d+)?)\/?$/; // chapter-12-5 is chapter 12.5

export async function tocLunox(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const items = linksFrom(html, u.origin, "a.lunox-chapter-item", ".lunox-chapter-name")
    .filter((i) => CHAPTER.test(i.url));
  const num = (x) => parseFloat(x.url.match(CHAPTER)[1].replace("-", "."));
  return dedupeByUrl(items).sort((a, b) => num(a) - num(b));
}
