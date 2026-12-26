// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Novelingua (novelingua.com): hand-maintained SitePad series pages.
// Most series are complete on one page (what exists is all the site hosts);
// the newest tail of long series lives on a sibling /{series}-front/ page
// linked as "Next Chapters". Merge both, sorted numerically.
export async function tocNovelingua(startUrl) {
  const u = new URL(startUrl);
  const byUrl = new Map();
  const merge = (html) => {
    for (const item of regexLinks(html, u.origin, /-chapter-/)) if (!byUrl.has(item.url)) byUrl.set(item.url, item);
  };
  const first = await smartGetText(startUrl);
  merge(first);
  const front = first.match(/href="(?:https?:\/\/[^"/]+)?(\/[a-z0-9-]+-front\/?)"/i)?.[1];
  if (front) {
    try { merge(await smartGetText(u.origin + front)); } catch { /* tail stays partial */ }
  }
  const num = (x) => {
    const m = x.url.match(/-chapter-(\d+)/);
    return m ? parseInt(m[1], 10) : -1; // extras (side stories, α) first
  };
  return [...byUrl.values()].sort((a, b) => num(a) - num(b));
}
