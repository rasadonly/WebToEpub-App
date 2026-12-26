// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { getText, httpGet } from "../fetch/http.js";

export async function tocNovelight(url) {
  const html = await getText(url);
  const origin = new URL(url).origin;

  const matches = [...html.matchAll(/href=["']([^"']+)["']/gi)].map(m => unwrapProxyUrl(m[1]));
  const chapterUrls = Array.from(new Set(matches.filter(u => u && u.includes("/book/chapter/"))));

  const pageItems = chapterUrls.map(u => {
    const chapterId = u.match(/chapter\/(\d+)/)?.[1] || "";
    return {
      url: absoluteUrl(origin, u),
      title: chapterId ? `Chapter ${chapterId}` : "Chapter"
    };
  });

  pageItems.reverse();
  return dedupeByUrl(pageItems);
}

export async function bodyNovelight(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const content = extractWithSelector(doc, '.chapter-text, .chapter-text__limit, .chapter-text__place, #chapter-content, article');
  if (content && content.replace(/<[^>]+>/g, '').trim().length > 30) {
    return content;
  }
  const chapterId = url.match(/chapter\/(\d+)/)?.[1];
  if (chapterId) {
    try {
      const origin = new URL(url).origin;
      const apiUrl = `${origin}/book/ajax/read-chapter/${chapterId}`;
      const res = await httpGet(apiUrl, { "X-Requested-With": "XMLHttpRequest" });
      const json = await res.json();
      const c = json?.content || "";
      if (c && c.replace(/<[^>]+>/g, "").trim().length > 30) return c;
    } catch {}
  }
  return content;
}
