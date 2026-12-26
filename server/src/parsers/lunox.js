import { fetchPagesComplete, getJson, incompleteError, smartGetText } from "../fetch/http.js";

// --- LunoxScans (lunoxscans.com): a Next.js site. The book page only carries
// the newest 12 chapters, but names the series id that the site's own public
// list API takes (at most 100 chapters per page). Chapters with a price are
// sold for coins and are left out: only free chapters go into a book.
// Chapter text comes from the generic parser.
const API = "https://api.lunoxscans.com/chapter/query";

function seriesId(html, slug) {
  // Page data sits in script strings, so its quotes may be escaped. The id
  // must belong to this book, not to a recommended one.
  for (const m of html.replace(/\\"/g, '"').matchAll(/"series_id":(\d+)[^{}]{0,300}?"series_slug":"([^"]+)"/g)) {
    if (m[2] === slug) return m[1];
  }
  return null;
}

export async function tocLunox(startUrl) {
  const u = new URL(startUrl);
  // /series/novels/{slug}[/chapter-N]; older links have no /novels part
  const slug = u.pathname.match(/^\/series\/(?:novels\/)?([^/]+)/)?.[1];
  if (!slug) throw new Error("Lunox: no book name in the URL");
  const book = `${u.origin}/series/novels/${slug}`;
  const id = seriesId(await smartGetText(book), slug);
  // Not left to the generic parser: it would find only the newest, paid chapters.
  if (!id) throw incompleteError("chapter list: Lunox did not show this book's details");
  const load = (page) => getJson(`${API}?page=${page}&perPage=100&order=asc&series_id=${id}`, 15000);
  const [first] = await fetchPagesComplete([1], 1, load);
  const pages = Array.from({ length: (Number(first.meta?.last_page) || 1) - 1 }, (_, i) => i + 2);
  const rest = await fetchPagesComplete(pages, 4, load);
  const byUrl = new Map();
  for (const c of [first, ...rest].flatMap((p) => p.data || [])) {
    if (!c.chapter_slug || c.price == null || Number(c.price) !== 0) continue;
    const url = `${book}/${c.chapter_slug}`;
    const name = (c.chapter_name || "").trim();
    const title = (c.chapter_title || "").trim();
    byUrl.set(url, { url, title: title && title !== name ? [name, title].filter(Boolean).join(": ") : name || c.chapter_slug });
  }
  return [...byUrl.values()];
}
