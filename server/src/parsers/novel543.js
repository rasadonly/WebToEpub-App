// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { bodyGeneric, dedupeByUrl, pickChapter } from "../fetch/generic.js";
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { incompleteError, smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Novel543 (novel543.com): book pages show Ch 1 + latest 12; the full
// list is the book's /{id}/dir page (single fetch, any length). Chapters
// are /{bookId}/8096_{n}.html; chapter TEXT is split across continuation
// pages 8096_{n}_2.html, _3… which the body parser stitches back together.
export async function tocNovel543(startUrl) {
  const u = new URL(startUrl);
  const id = u.pathname.split('/').filter(Boolean)[0];
  if (!/^\d+$/.test(id || '')) return [];
  const html = await smartGetText(`${u.origin}/${id}/dir`);
  const all = dedupeByUrl(regexLinks(html, u.origin, /\/\d+_\d+\.html$/));
  const own = all.filter((i) => new URL(i.url).pathname.startsWith(`/${id}/`));
  const items = own.length ? own : all;
  const num = (x) => parseInt(x.url.match(/_(\d+)\.html$/)?.[1] || '0', 10);
  return items.sort((a, b) => num(a) - num(b));
}

export async function bodyNovel543(url) {
  const parts = [];
  const first = await bodyGeneric(url, 'div.chapter-content');
  if (first) parts.push(first);
  for (let n = 2; n <= 6; n++) {
    const cont = url.replace(/\.html$/, `_${n}.html`);
    try {
      const doc = parseHtml(await smartGetText(cont, 20000, 75000));
      // The last part can be a line or two, so any text in the chapter's own
      // container counts; other containers must hold a real amount of text.
      const own = extractWithSelector(doc, 'div.chapter-content');
      const length = (h) => h.replace(/<[^>]+>/g, '').trim().length;
      const html = length(own) ? own : pickChapter(doc).html;
      if (parts.includes(html)) break; // sent back to an earlier part
      if (length(html) > 100) { parts.push(html); continue; }
      if (length(own)) parts.push(own);
    } catch (e) {
      // 404 means there is no such part; anything else would cut the chapter.
      if (e?.status !== 404) throw incompleteError(`chapter: part ${n} could not be loaded`, e);
    }
    break;
  }
  return parts.join('\n');
}
