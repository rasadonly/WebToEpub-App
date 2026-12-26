// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Timotxt (timotxt.com): the book page shows only the latest-12 window;
// the full ordered list lives at /{bookId}/dir.
export async function tocTimotxt(startUrl) {
  const u = new URL(startUrl);
  const id = u.pathname.split('/').filter(Boolean)[0];
  if (!id) return [];
  const html = await smartGetText(`${u.origin}/${id}/dir`);
  const items = regexLinks(html, u.origin, /\.html$/)
    .filter((i) => new RegExp(`/${id}/\\d+\\.html$`).test(i.url));
  const num = (x) => parseInt(x.url.match(/(\d+)\.html$/)?.[1] || '0', 10);
  return dedupeByUrl(items).sort((a, b) => num(a) - num(b));
}
