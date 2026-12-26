// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- Alphapolis (alphapolis.co.jp): the work page embeds its full episode
// list as JSON ("episodes":[{episodeNo,url,mainTitle,dispOrder,isPublic}]).
// Episode pages render their text into div#novelBody (see body selectors).
export async function tocAlphapolis(startUrl) {
  const html = await getText(startUrl);
  const i = html.indexOf('"episodes":');
  if (i < 0) return [];
  const start = html.indexOf('[', i);
  if (start < 0) return [];
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let j = start; j < html.length; j++) {
    const c = html[j];
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === '[') depth++;
    else if (c === ']') { depth--; if (depth === 0) { end = j; break; } }
  }
  if (end < 0) return [];
  let eps;
  try { eps = JSON.parse(html.slice(start, end + 1)); } catch { return []; }
  const origin = new URL(startUrl).origin;
  return eps
    .filter((e) => e && e.isPublic !== false && e.url)
    .sort((a, b) => (a.dispOrder || 0) - (b.dispOrder || 0))
    .map((e) => ({ title: String(e.mainTitle || `Episode ${e.episodeNo || ''}`).trim(), url: absoluteUrl(origin, e.url) }));
}
