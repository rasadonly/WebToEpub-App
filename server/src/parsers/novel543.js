// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { bodyGeneric, dedupeByUrl } from "../fetch/generic.js";
import { smartGetText } from "../fetch/http.js";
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
  const items = dedupeByUrl(regexLinks(html, u.origin, /\/\d+_\d+\.html$/));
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
      const html = await bodyGeneric(cont, 'div.chapter-content');
      if (html && html.replace(/<[^>]+>/g, '').trim().length > 100) { parts.push(html); continue; }
    } catch { /* no more parts */ }
    break;
  }
  return parts.join('\n');
}
