// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- TomoTranslations (tomotranslations.com): the series page links ALL
// chapters, but the early ones live on the old tomotranslations.wordpress.com
// host — the generic sweep's same-host scoping drops them.
export async function tocTomoTranslations(startUrl) {
  const html = await smartGetText(startUrl);
  const items = regexLinks(html, startUrl, /\/(19|20)\d{2}\//)
    .filter((i) => /tomotranslations\.(wordpress\.)?com/.test(i.url) && /chapter/i.test(i.url));
  return dedupeByUrl(items);
}
