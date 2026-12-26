// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- SciFiStories (scifistories.com): storyInfo.php?id=N is metadata only
// (no chapter links at all). It links a reader index at /s/{id}/{slug} (or
// /n/… for novels) listing every chapter at /s|n/{id}/{slug}/{n}.
// NOTE: anonymous chapter text is truncated mid-chapter by the site
// ("To read the complete story you need to be logged in") — preview-only
// by design; the TOC is the fixable part.
export async function tocScifiStories(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const idx = html.match(new RegExp(`href="(/(?:s|n)/\\d+/[^"]+)"`))?.[1];
  if (!idx) return [];
  const indexHtml = await smartGetText(u.origin + idx);
  const items = regexLinks(indexHtml, u.origin, new RegExp(`${idx.replace(/[.*+?^${'{}'}()|[\]\\]/g, '\\$&')}/\\d+$`));
  return items.sort((a, b) => parseInt(a.url.split('/').pop(), 10) - parseInt(b.url.split('/').pop(), 10));
}
