// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom } from "../fetch/generic.js";
import { getText } from "../fetch/http.js";

// --- Webnovel (Qidian International): the /catalog page holds every chapter ---
export async function tocWebnovel(url) {
  const catalog = url
    .replace(/(\/book\/(?:.*?_)?\d+\b).*/, "$1/catalog")
    .replace(/(\/comic\/(?:.*?_)?\d+\b).*/, "$1/catalog");
  const html = await getText(catalog);
  let items = linksFrom(html, catalog, "ul.content-list a[href], div.volume-item ol a[href]");
  if (!items.length) {
    items = linksFrom(html, catalog, "a[href*='/book/'][href*='_']");
    // Page-wide links include other books: keep this book's chapters if any match.
    const id = catalog.match(/(\d+)\/catalog$/)?.[1];
    const own = items.filter((i) => new RegExp(`/book/(?:[^/]*_)?${id}/[^/]*\\d`).test(i.url));
    if (own.length) items = own;
  }
  return dedupeByUrl(items);
}
