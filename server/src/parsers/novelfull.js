// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { fetchPagesComplete, getText } from "../fetch/http.js";

export async function tocNovelFull(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  let limit = 1;
  const options = doc.querySelectorAll("#indexselect option");
  if (options.length > 0) {
    limit = options.length;
  } else {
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
  const urls = [];
  for (let i = 2; i <= limit; i++) urls.push(`${url}?page=${i}&per-page=50`);
  const htmls = await fetchPagesComplete(urls, 8, (u) => getText(u));
  htmls.forEach((h) => h && results.push(...collect(h)));
  return results;
}
