// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom } from "../fetch/generic.js";
import { getText } from "../fetch/http.js";

// --- FicWad: list of stories for an author / story chapters ---
export async function tocFicwad(url) {
  const html = await getText(url);
  const origin = 'https://ficwad.com';
  // Every entry also links to its /story/XXXX/reviews page.
  const stories = (selector) => dedupeByUrl(linksFrom(html, origin, selector).filter((i) => /\/story\/\d+\/?$/.test(i.url)));
  // Story page: /story/XXXX — chapters listed in #chapters
  const chaps = stories('#chapters a[href], .chapter_list a[href], .chapters a[href]');
  if (chaps.length) return chaps;
  // Single-chapter story, or author page (/a/XXXX) — list all their stories
  return stories('a[href*="/story/"]');
}
