// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- WuxiaWorld.eu (Next.js): the book page's __NEXT_DATA__ carries the first
// 100 TOC items plus the page ranges; the remaining pages come from the
// /_next/data/<buildId>/novel/<slug>.json?page=N routes. Chapter pages live at
// /chapter/<slug>-<number> and server-render their text into #chapter-content.
export async function tocWuxiaWorldEu(startUrl) {
  const u = new URL(startUrl);
  const slug = (u.pathname.match(/\/novel\/([^/?#]+)/) || [])[1];
  if (!slug) return [];
  const doc = parseHtml(await getText(startUrl));
  const ndText = doc.querySelector("script#__NEXT_DATA__")?.textContent;
  if (!ndText) return [];
  let nd;
  try { nd = JSON.parse(ndText); } catch { return []; }
  const pp = nd?.props?.pageProps || {};
  const buildId = nd?.buildId;
  const pages = Array.isArray(pp?.toc?.ranges) ? pp.toc.ranges.length : 1;
  const byNumber = new Map();
  const addItems = (items) => {
    for (const it of items || []) {
      const n = Number(it?.number);
      if (!Number.isFinite(n) || n <= 0 || byNumber.has(n)) continue;
      byNumber.set(n, {
        title: String(it?.title || `Chapter ${n}`).trim(),
        url: `${u.origin}/chapter/${slug}-${n}`,
      });
    }
  };
  addItems(pp?.toc?.items);
  if (buildId && pages > 1) {
    const rest = [];
    for (let p = 2; p <= Math.min(pages, 400); p++) rest.push(p);
    for (let i = 0; i < rest.length; i += 6) {
      await Promise.all(rest.slice(i, i + 6).map(async (p) => {
        try {
          const j = JSON.parse(await getText(`${u.origin}/_next/data/${buildId}/novel/${slug}.json?page=${p}`));
          addItems(j?.pageProps?.toc?.items);
        } catch { /* keep the pages that did load */ }
      }));
    }
  }
  return [...byNumber.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}
