// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Twkan (twkan.com): /book/{id}/index.html renders only a preview
// (first 15 + latest ~21); the page's LoadMore() pulls the complete list
// from /ajax_novels/chapterlist/{id}.html as an HTML fragment.
export async function tocTwkan(startUrl) {
  const u = new URL(startUrl);
  const id = u.pathname.match(/\/book\/(\d+)/i)?.[1];
  if (!id) return [];
  const html = await smartGetText(`${u.origin}/ajax_novels/chapterlist/${id}.html`);
  return regexLinks(html, u.origin, new RegExp(`/txt/${id}/`));
}
