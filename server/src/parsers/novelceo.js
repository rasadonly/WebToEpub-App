// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { getText, retryTocPage } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- NovelCEO (novelceo.com, incl. noveldrama.org redirects): the book page
// only embeds the first 30 chapters, but its own JS loads the full list from
// /ajax/chapter-archive?novelId={slug} in one call (NovelBin-family endpoint).
export async function tocNovelCeo(startUrl) {
  const u = new URL(startUrl);
  const slug = u.pathname.split('/').filter(Boolean).pop();
  if (!slug) return [];
  const listUrl = `${u.origin}/ajax/chapter-archive?novelId=${encodeURIComponent(slug)}`;
  const html = await retryTocPage(() => getText(listUrl).catch((e) => {
    if (e?.status === 404) return ""; // not a book of this site
    throw e;
  }), 1);
  return dedupeByUrl(regexLinks(html, u.origin, /\/chapter-\d+/));
}
