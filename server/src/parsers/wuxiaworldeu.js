// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { getText, tocPaginated } from "../fetch/http.js";

// --- WuxiaWorld.eu (Next.js): the book page's __NEXT_DATA__ carries the first
// 100 TOC items plus the page ranges; the remaining pages come from the
// /_next/data/<buildId>/novel/<slug>.json?page=N routes. Chapter pages live at
// /chapter/<slug>-<number> and server-render their text into #chapter-content.
export async function tocWuxiaWorldEu(startUrl, ctx = null) {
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
  const collect = (items) => ({
    rawCount: (items || []).length,
    items: (items || []).flatMap((it) => {
      const n = Number(it?.number);
      return Number.isFinite(n) && n > 0
        ? [{ title: String(it?.title || `Chapter ${n}`).trim(), url: `${u.origin}/chapter/${slug}-${n}`, _num: n }] : [];
    }),
  });
  const firstItems = collect(pp?.toc?.items).items;
  const items = buildId && pages > 1 ? await tocPaginated({
    ctx, host: u.hostname, firstItems, totalPages: Math.min(pages, 400), concurrency: 6,
    loadPage: async (p) => JSON.parse(await getText(`${u.origin}/_next/data/${buildId}/novel/${slug}.json?page=${p}`)),
    collect: (j) => collect(j?.pageProps?.toc?.items), dedupe: false,
  }) : firstItems;
  const byNumber = new Map();
  for (const i of items) if (!byNumber.has(i._num)) byNumber.set(i._num, i);
  return [...byNumber.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => ({ url: v.url, title: v.title }));
}
