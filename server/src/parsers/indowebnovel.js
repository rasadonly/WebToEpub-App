// indowebnovel.id, and the .com alias read through it: the two are
// plugin aliases of one site (same parser/selectors in the registry),
// but .com's origin empty-replies/times out from datacenter egress and
// Firecrawl 500s on it, while .id answers direct and its WP REST
// category validates the exact slug+count (verified 2 Jan 2027:
// martial-world, 2,276). A .com slug the .id category does not carry
// returns [] and the old site-config/Firecrawl path decides, as before.
// The series page carries every chapter in one newest-first list —
// 1.3 MB for Martial World's 2,276 chapters — so the live reader's
// first batch waited for the whole page through the route ladder
// (41-45 s in production, 2 Jan 2027). The same chapters are WordPress
// posts in a category named by the series slug (verified live
// 2 Jan 2027: category martial-world, count 2,276, date-ascending
// order identical to the series list reversed, titles identical once
// the list's date suffix is dropped). Read that category instead:
// page 1 (100 opening chapters) emits at once, the remaining pages
// crawl in parallel lanes and emit as the contiguous prefix completes
// (the Read-Novel pattern). Pacing is untouched: every request still
// goes through the shared httpGet ladder/throttle, and tocPaginated
// caps paced hosts to one lane.
// Anything that does not validate — no category with the series slug
// (some series have none), a count the pages do not add up to —
// returns []/throws a plain error so the caller falls back to the
// existing generic series-page list, complete as before.
import { plainText } from "../fetch/html.js";
import { getJson, tocPaginated } from "../fetch/http.js";

const PAGE_SIZE = 100; // the WP REST per_page maximum

export async function tocIndowebnovelId(url, ctx = null) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return [];
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "indowebnovel.id" && host !== "indowebnovel.com") return [];
  const slug = u.pathname.match(/^\/series\/([^/]+)\/?$/)?.[1];
  if (!slug) return [];

  // Always the .id API (see header): chapter links it returns are .id
  // addresses, which the generic body path already reads.
  const api = "https://indowebnovel.id/wp-json/wp/v2";
  const categories = await getJson(
    `${api}/categories?slug=${encodeURIComponent(slug)}&_fields=id,slug,count`, 15000);
  const category = Array.isArray(categories)
    ? categories.find((c) => c?.slug === slug)
    : null;
  const count = Number(category?.count);
  if (!category || !Number.isInteger(category.id) || !Number.isInteger(count)
    || count <= 0 || count > 20_000) return [];

  const collect = (posts) => {
    if (!Array.isArray(posts)) throw new Error("Indowebnovel: chapter page was not a list");
    return posts.map((post) => {
      const link = String(post?.link || "");
      let host = "";
      try { host = new URL(link).hostname.toLowerCase().replace(/^www\./, ""); } catch { /* invalid below */ }
      if (host !== "indowebnovel.id")
        throw new Error("Indowebnovel: chapter page carried a foreign link");
      return { url: link, title: plainText(post?.title?.rendered) };
    });
  };
  const loadPage = async (page) => collect(await getJson(
    `${api}/posts?categories=${category.id}&per_page=${PAGE_SIZE}&page=${page}`
    + "&orderby=date&order=asc&_fields=link,title", 15000));

  // Page 1 is validated before it can emit: a short or duplicated
  // opening page means this category is not the series list.
  const firstItems = await loadPage(1);
  if (firstItems.length !== Math.min(PAGE_SIZE, count)
    || new Set(firstItems.map((i) => i.url)).size !== firstItems.length)
    throw new Error("Indowebnovel: opening chapter page did not validate");

  const items = await tocPaginated({
    ctx,
    host: "indowebnovel.id",
    firstItems,
    totalPages: Math.ceil(count / PAGE_SIZE),
    loadPage,
    collect: (pageItems) => ({ items: pageItems, rawCount: pageItems.length }),
  });
  // The category count is the completeness contract. A mismatch is a
  // plain error (not incomplete) so the generic series page decides.
  if (items.length !== count)
    throw new Error(`Indowebnovel: category promised ${count} chapters, pages gave ${items.length}`);
  return items;
}
