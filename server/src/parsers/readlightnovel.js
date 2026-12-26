// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom, tryText } from "../fetch/generic.js";
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- ReadLightNovel (.me / .org / .mobi): AJAX chapter list ---
export async function tocReadLightNovel(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const origin = new URL(url).origin;
  // Try AJAX endpoint
  const novelId = html.match(/data-novel-id=["'](\d+)["']/)?.[1] ||
    html.match(/"novel_id"\s*:\s*(\d+)/)?.[1];
  if (novelId) {
    const ajaxHtml = await tryText(`${origin}/ajax/chapters/?novel_id=${novelId}`);
    const items = linksFrom(ajaxHtml, origin, 'a[href]')
      .filter(i => /chapter|chap|ch-?\d/i.test(i.url));
    if (items.length) return items;
  }
  // Fallback: HTML chapter list
  const items = linksFrom(html, url, '.list-chapter a, ul.chapter-list a, #chapter-list a');
  return dedupeByUrl(items);
}

export async function bodyReadLightNovel(url) {
  return extractWithSelector(parseHtml(await getText(url)),
    '.chapter-content, #chapter-content, .desc, .novel-body');
}
