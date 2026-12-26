// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Asianovel (asianovel.net): story pages server-render the complete
// list and www works end-to-end; the bare-domain form returns TOC 0
// because every chapter href is an absolute www URL and the sweep drops
// cross-origin links. Normalize the input to www and collect here.
export async function tocAsianovel(startUrl) {
  const u = new URL(startUrl.replace('://asianovel.net', '://www.asianovel.net'));
  const html = await smartGetText(u.toString());
  const start = html.indexOf('chapter-group__list');
  if (start < 0) return [];
  const region = html.slice(start, start + 500000);
  return dedupeByUrl(regexLinks(region, u.origin, /\/chapter\//));
}
