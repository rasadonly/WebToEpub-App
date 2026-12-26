// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, extractWithSelector, parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { fetchPagesComplete, getText } from "../fetch/http.js";

export async function tocNovelFire(url) {
  let base = url.replace(/\/$/, "");
  // NovelFire restructured book URLs from /novel/{slug} to /book/{slug};
  // the old /novel/ URLs now 404. Rewrite so saved/old links keep working.
  base = base.replace(/\/novel\//, "/book/");
  if (base.endsWith("/chapters")) base = base.slice(0, -"/chapters".length);
  const chaptersUrl = `${base}/chapters`;
  const firstHtml = await getText(chaptersUrl);

  const collect = (html) => {
    const items = [];
    parseHtml(html)
      .querySelectorAll(".chapter-list li a, #chapter-list li a")
      .forEach((a) => {
        const href = a.getAttribute("href");
        // Rendering proxies rewrite hrefs as ?url=<encoded target>, which
        // hides the "/chapter-" marker — test the unwrapped URL instead.
        const clean = href ? unwrapProxyUrl(href) : "";
        // Only include actual chapter URLs, not nav/latest links
        if (clean.includes('/chapter-')) {
          // Anchor text concatenates number + title + "x ago" update time;
          // the clean title lives on .chapter-title / the title attribute.
          const t =
            a.querySelector?.(".chapter-title")?.textContent?.trim() ||
            a.getAttribute("title") ||
            (a.textContent || "").trim();
          items.push({ url: absoluteUrl(chaptersUrl, clean), title: t });
        }
      });
    return items;
  };

  const firstBatch = collect(firstHtml);
  const chapsPerPage = firstBatch.length || 100;

  // Detect max page from pagination links
  const paginationPages = [...new Set([...firstHtml.matchAll(/chapters\?page=(\d+)/g)].map((m) => +m[1]))];
  const pageFromPagination = paginationPages.length ? Math.max(...paginationPages) : 1;

  // Fallback: use max="" attribute on chapter-number input to calculate total pages
  const maxChapMatch = firstHtml.match(/max="(\d+)"/);
  const totalChaps = maxChapMatch ? parseInt(maxChapMatch[1]) : 0;
  const pageFromTotal = totalChaps > 0 ? Math.ceil(totalChaps / chapsPerPage) : 1;

  const maxPage = Math.max(pageFromPagination, pageFromTotal);

  const results = [...firstBatch];
  if (maxPage > 1) {
    const pageNums = Array.from({ length: Math.min(maxPage, 400) - 1 }, (_, i) => i + 2);
    const htmls = await fetchPagesComplete(pageNums, 8, (p) => getText(`${chaptersUrl}?page=${p}`));
    htmls.forEach((h) => h && results.push(...collect(h)));
  }
  return results;
}

export async function bodyNovelFire(url) {
  return extractWithSelector(parseHtml(await getText(url)), "#content, .chapter-content");
}
