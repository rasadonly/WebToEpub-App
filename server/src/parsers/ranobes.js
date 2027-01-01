// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom, textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { fetchPagesComplete, getText } from "../fetch/http.js";

// --- Ranobes: /chapters/<id>/ with page/N/ pagination, newest first ---
export async function tocRanobes(url) {
  // Book pages (/ranobe/{id}-{slug}.html) 404 on the plain fetch route, but
  // the chapter index is addressable directly: /chapters/{slug}/.
  let tocUrl = null;
  const bookM = new URL(url).pathname.match(/\/ranobe\/\d+-([a-z0-9-]+)\.html$/i);
  // An index address is used as is: its own links lead to later pages.
  const indexM = new URL(url).pathname.match(/^\/chapters\/(?!page\/)([^/]+)/i);
  const slug = bookM?.[1] || indexM?.[1];
  if (slug) tocUrl = `${new URL(url).origin}/chapters/${slug}/`;
  let html = '';
  if (!tocUrl) {
    html = await getText(url);
    const doc = parseHtml(html);
    tocUrl =
      doc.querySelector("div.r-fullstory-chapters-foot a[href*='/chapters/']")?.getAttribute("href") ||
      doc.querySelector("a[href*='/chapters/']")?.getAttribute("href");
    if (!tocUrl) {
      return linksFrom(html, url, "ul.chapters-scroll-list a", ".title").reverse();
    }
  }
  tocUrl = absoluteUrl(url, tocUrl).replace(/\/$/, "") + "/";
  const tocHtml = await getText(tocUrl);
  const pagesCount =
    parseInt(tocHtml.match(/"pages_count"\s*:\s*(\d+)/)?.[1] || "0") ||
    [...parseHtml(tocHtml).querySelectorAll(".pages a")]
      .map((a) => parseInt(textOf(a)))
      .filter((n) => !isNaN(n))
      .reduce((a, b) => Math.max(a, b), 1);
  const pick = (h) => linksFrom(h, tocUrl, "div#dle-content a[title], .cat_line a, ul.chapters-scroll-list a");
  let items = pick(tocHtml);
  const pages = Array.from({ length: Math.min(Math.max(pagesCount, 1), 400) - 1 }, (_, i) => i + 2);
  const htmls = await fetchPagesComplete(pages, 8, async (p) => { try { return (await getText(`${tocUrl}page/${p}/`)) || " "; } catch { return " "; } });
  htmls.forEach((h, i) => {
    const more = pick(h);
    if (!more.length && pages[i] < pagesCount)
      throw new Error(`Incomplete chapter list: page ${pages[i]} of ${pagesCount} came back empty — please try again`);
    items = items.concat(more);
  });
  return dedupeByUrl(items).reverse();
}
