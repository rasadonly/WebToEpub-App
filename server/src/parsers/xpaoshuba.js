// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { guardedFetch } from "../fetch/guard.js";
import { UA } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- xpaoshuba (m.xpaoshuba.com): chapter lists paginate as
// /Partlist/{id}_{n}/ (50 per page); page 1 links the last page.
export async function tocXpaoshuba(startUrl) {
  const u = new URL(startUrl);
  const m = u.pathname.match(/\/Partlist\/(\d+)(?:_\d+)?\/?$/i) ||
    u.pathname.match(/\/book\/(\d+)(?:\/index\.html)?\/?$/i);
  if (!m) return [];
  const id = m[1];
  // Direct fetches are fast here (~1s); the proxy sweep is not, and a big
  // book has 250+ list pages — fetch them with a small concurrency pool.
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const direct = async (url) => {
    const r = await guardedFetch(url, { headers: { 'User-Agent': UA } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  };
  const pageItems = (html) => regexLinks(html, u.origin, /\.shtml$/).filter((i) => i.url.includes(`/Partlist/${id}/`));
  const first = await direct(`${u.origin}/Partlist/${id}/`);
  let lastPage = 1;
  for (const mm of first.matchAll(new RegExp(`/Partlist/${id}_(\\d+)/`, 'g'))) lastPage = Math.max(lastPage, parseInt(mm[1], 10));
  const pages = new Map([[1, pageItems(first)]]);
  const queue = [];
  for (let n = 2; n <= Math.min(lastPage, 400); n++) queue.push(n);
  let qi = 0;
  const worker = async () => {
    while (qi < queue.length) {
      const n = queue[qi++];
      try { pages.set(n, pageItems(await direct(`${u.origin}/Partlist/${id}_${n}/`))); } catch { /* skip page */ }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const byUrl = new Map();
  for (let n = 1; n <= lastPage; n++) for (const it of pages.get(n) || []) if (!byUrl.has(it.url)) byUrl.set(it.url, it);
  const out = [...byUrl.values()];
  // Desktop serves the whole catalog on one page (newest-first) and the
  // book page's embedded latest block lands ahead of it; mobile pages
  // ascend. When titles carry chapter numbers, sort ascending outright.
  const chapNo = (t) => parseInt((String(t).match(/第\s*(\d+)\s*章/) || [])[1] || '0', 10);
  const numbered = out.filter((x) => chapNo(x.title) > 0).length;
  if (numbered >= Math.max(10, out.length * 0.9)) out.sort((a, b) => chapNo(a.title) - chapNo(b.title));
  return out;
}
