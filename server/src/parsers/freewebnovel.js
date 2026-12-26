// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { fetchPagesComplete, getText } from "../fetch/http.js";

// ---------------- TOC parsers ----------------

export async function tocFreeWebNovel(url) {
  let base = url.split("?")[0].replace(/\/$/, "");
  // FreeWebNovel restructured book URLs from /{slug}.html to /novel/{slug};
  // the old .html URLs now 404. Rewrite so saved/old links keep working.
  base = base.replace(/^(https?:\/\/[^/]+\/)([a-z0-9-]+)\.html$/i, "$1novel/$2");
  const html = await getText(base);
  const doc = parseHtml(html);
  const out = [];

  const collect = (d) => {
    d.querySelectorAll("#idData li > a").forEach((a) => {
      const href = a.getAttribute("href");
      if (href) {
        out.push({
          url: absoluteUrl(base, href),
          title: (a.textContent || "").trim() || a.getAttribute("title") || "",
        });
      }
    });
  };

  collect(doc);

  const options = doc.querySelectorAll("#indexselect option");
  const totalPage = options.length || 1;

  const pages = [];
  for (let p = 2; p <= Math.min(totalPage, 400); p++) {
    pages.push(`${base}?page=${p}`);
  }

  const htmls = await fetchPagesComplete(pages, 8, (pageUrl) => getText(pageUrl));

  htmls.forEach((h) => {
    if (h) collect(parseHtml(h));
  });

  return out;
}

// ---------------- readthedrama.com ----------------

// ---------------- Body parsers ----------------

export async function bodyFreeWebNovel(url) {
  return extractWithSelector(parseHtml(await getText(url)), "#article, .chapter-content, #chr-content");
}
