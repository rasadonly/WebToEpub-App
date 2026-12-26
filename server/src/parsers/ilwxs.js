// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { retryTocPage, smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Ilwxs mobile (m.ilwxs.com): the book list paginates on the book URL
// itself — /shu/{id}/ then /shu/{id}_{n}/ (~50 per page, ascending).
export async function tocIlwxsMobile(startUrl) {
  const u = new URL(startUrl);
  const m = u.pathname.match(/^\/(shu\/\d+)(?:_\d+)?\/?$/);
  if (!m) return [];
  const bookPath = '/' + m[1];
  const byUrl = new Map();
  const merge = (html) => {
    let added = 0;
    for (const item of regexLinks(html, u.origin, /\.html$/)) {
      if (!item.url.includes(bookPath + '/')) continue;
      // Every page opens with a link to the newest chapter; its later place in
      // the list itself is the right one.
      if (!byUrl.delete(item.url)) added++;
      byUrl.set(item.url, item);
    }
    return added;
  };
  const first = await smartGetText(`${u.origin}${bookPath}/`); // the address may be a later list page
  merge(first);
  let lastPage = 1;
  for (const mm of first.matchAll(new RegExp(bookPath.replace('/', '\\/') + '_(\\d+)/', 'g'))) lastPage = Math.max(lastPage, parseInt(mm[1], 10));
  for (let n = 2; n <= Math.min(lastPage, 200); n++) {
    let html;
    html = await retryTocPage(() => smartGetText(`${u.origin}${bookPath}_${n}/`), byUrl.size);
    if (!html) break;
    if (!merge(html) && n > lastPage) break;
  }
  return [...byUrl.values()];
}
