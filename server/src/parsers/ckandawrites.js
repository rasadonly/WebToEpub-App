// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- CkandaWrites (ckandawrites.online): WP series pages server-render the
// complete episode list inside .eplister (newest-first). Scope collection
// to that block (the generic sweep also catches ~0.5% foreign furniture
// links) and reverse into reading order.
export async function tocCkandaWrites(startUrl) {
  const html = await smartGetText(startUrl);
  const start = html.indexOf('eplister');
  if (start < 0) return [];
  const end = html.indexOf('</ul>', start);
  const region = html.slice(start, end > start ? end : start + 400000);
  const items = regexLinks(region, startUrl, /chapter|\-\d+\-\d+\/?$/);
  return dedupeByUrl(items).reverse();
}
