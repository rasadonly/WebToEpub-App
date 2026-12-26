// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom } from "../fetch/generic.js";
import { getText } from "../fetch/http.js";

// --- FicWad: list of stories for an author / story chapters ---
export async function tocFicwad(url) {
  const html = await getText(url);
  const origin = 'https://ficwad.com';
  // Story page: /story/XXXX — chapters listed in .chapter_list
  const chaps = linksFrom(html, origin, '.chapter_list a[href], .chapters a[href], a[href*="/story/"]');
  if (chaps.length > 1) return dedupeByUrl(chaps);
  // Author page: /a/XXXX — list all their stories
  return linksFrom(html, origin, 'a[href*="/story/"]').filter(i => !/author/.test(i.url));
}
