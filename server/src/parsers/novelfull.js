// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { fetchPagesComplete, getText } from "../fetch/http.js";

export async function tocNovelFull(url, ctx = null) {
  const html = await getText(url);
  const doc = parseHtml(html);
  // The chapter-list block names the site's own list endpoint and totals:
  // /ajax-chapter-list?novelId=<id>&page=<n> answers with just that page's
  // <li> rows (~13 KB) instead of the whole book page (~107 KB). A big book
  // (Monster Paradise: 1,935 chapters, 49 pages) took ~96 s crawling full
  // pages — past the live reader's 90 s server wait, so the reader failed
  // while the EPUB job (no such wait) worked (1 Jan 2027).
  const listEl = doc.querySelector("#list-chapter[data-novel-id]");
  const novelId = listEl?.getAttribute("data-novel-id") || "";
  const totalChapters = parseInt(listEl?.getAttribute("data-total-chapters") || "", 10) || 0;
  let limit = parseInt(listEl?.getAttribute("data-total-page") || "", 10) || 1;
  const options = doc.querySelectorAll("#indexselect option");
  if (options.length > 0) {
    limit = Math.max(limit, options.length);
  } else if (limit <= 1) {
    const lastPageEl = doc.querySelector("li.last a");
    if (lastPageEl) {
      const rawHref = unwrapProxyUrl(lastPageEl.getAttribute("href") || "");
      // data-page counts from 0, the page= in the address from 1.
      const index = lastPageEl.getAttribute("data-page");
      const page = new URL(rawHref, url).searchParams.get("page");
      if (index) limit = parseInt(index) + 1;
      else if (page) limit = parseInt(page);
    }
  }
  const origin = new URL(url).origin;
  const collect = (h) => {
    const items = [];
    parseHtml(h)
      .querySelectorAll("#idData li a, #idData a, ul.list-chapter a, .list-chapter a, ul.chapter-list a")
      .forEach((a) => {
        const href = a.getAttribute("href");
        if (href) items.push({ url: absoluteUrl(origin, href), title: (a.textContent || "").trim() });
      });
    return items;
  };
  const results = collect(html);
  if (limit <= 1) return results;
  // First page is a true prefix: let the reader open on it while the
  // remaining pages crawl (converter still waits for the complete list).
  try { ctx?.emit?.(results, { pagesDone: 1, pagesTotal: limit }); } catch { /* preview only */ }

  if (novelId) {
    try {
      const listPath = listEl.getAttribute("data-list-url") || "/ajax-chapter-list";
      const urls = [];
      for (let i = 2; i <= limit; i++) {
        urls.push(`${origin}${listPath}?novelId=${encodeURIComponent(novelId)}&page=${i}`);
      }
      const bodies = await fetchPagesComplete(urls, 8, (u) => getText(u));
      const items = [...results];
      for (const body of bodies) {
        const data = JSON.parse(body);
        if (data?.code !== 200 || !data.html) throw new Error("chapter list endpoint refused");
        items.push(...collect(`<ul id="idData">${data.html}</ul>`));
      }
      // A short answer is not the book: fall through to the full pages.
      if (!totalChapters || items.length >= totalChapters) return items;
    } catch { /* full-page crawl below */ }
  }

  const urls = [];
  for (let i = 2; i <= limit; i++) urls.push(`${url}?page=${i}&per-page=50`);
  const htmls = await fetchPagesComplete(urls, 8, (u) => getText(u));
  htmls.forEach((h) => h && results.push(...collect(h)));
  return results;
}
