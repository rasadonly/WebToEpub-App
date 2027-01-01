// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { fetchPagesComplete, smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Wuxia.click (WuxiaWorld.eu-family software): the book page paginates
// its chapter list inline at ?page=N (~100 per page); chapters live at
// /chapter/{slug}-{n}.
export async function tocWuxiaClick(startUrl) {
  const u = new URL(startUrl);
  const slug = u.pathname.split('/').filter(Boolean).pop();
  if (!slug) return [];
  const base = `${u.origin}/novel/${slug}`;
  const byNum = new Map();
  const collect = (html) => {
    for (const item of regexLinks(html, u.origin, /\/chapter\//)) {
      const n = parseInt(item.url.match(/-(\d+)\/?$/)?.[1], 10);
      if (!Number.isNaN(n) && item.url.includes(`/chapter/${slug}-`)) byNum.set(n, item);
    }
  };
  const first = await smartGetText(base);
  collect(first);
  let maxPage = 1;
  for (const m of first.matchAll(/[?&]page=(\d+)/g)) maxPage = Math.max(maxPage, parseInt(m[1], 10));
  const pages = Array.from({ length: Math.min(maxPage, 80) - 1 }, (_, i) => i + 2);
  const htmls = await fetchPagesComplete(pages, 8, (p) => smartGetText(`${base}?page=${p}`));
  htmls.forEach(collect);
  return [...byNum.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}
