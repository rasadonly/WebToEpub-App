// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- UniversalNovel (universalnovel.com): /series/{slug}/ pages work via
// the eplister config, but a pasted CHAPTER URL has no eplister and the
// sweep harvests the comments widget. Normalize any input to the series
// page and read its eplister.
export async function tocUniversalNovel(startUrl) {
  const u = new URL(startUrl);
  let slug = u.pathname.match(/^\/series\/([a-z0-9-]+)\/?$/i)?.[1];
  if (!slug) slug = u.pathname.match(/^\/([a-z0-9-]+?)-chapter-\d+(?:-\d+)?\/?$/i)?.[1];
  if (!slug) return [];
  const html = await smartGetText(`${u.origin}/series/${slug}/`);
  const start = html.indexOf('eplister');
  if (start < 0) return [];
  const end = html.indexOf('</ul>', start);
  const region = html.slice(start, end > start ? end : start + 400000);
  return dedupeByUrl(regexLinks(region, u.origin, /-chapter-/));
}
