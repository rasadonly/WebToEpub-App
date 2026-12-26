// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { linksFrom, tryText } from "../fetch/generic.js";
import { parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- CreativeNovels: chapter list AJAX ---
export async function tocCreativeNovels(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const postId = html.match(/"postId":(\d+)/)?.[1] ||
    doc.querySelector('[data-post-id]')?.getAttribute('data-post-id');
  if (!postId) {
    return linksFrom(html, url, '.lcp_catlist a[href], .chapter-list a[href]');
  }
  const origin = new URL(url).origin;
  const ajaxHtml = await tryText(`${origin}/wp-admin/admin-ajax.php?action=lcp_category&catid=${postId}&order=ASC`);
  const chapters = (source) => linksFrom(source, url, 'a[href]').filter(i => /chapter|chap|ch[-_]?\d/i.test(i.url));
  // WordPress answers "0" when it has no such list; use the page's links then.
  const listed = chapters(ajaxHtml);
  return listed.length ? listed : chapters(html);
}
