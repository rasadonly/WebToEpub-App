// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { guardedFetch } from "../fetch/guard.js";
import { DEFAULT_HEADERS, fetchPagesComplete, smartGetText } from "../fetch/http.js";

// --- WeTriedTLS (wetriedtls.com): a Next.js front over an external API at
// api.wetriedtls.com. The series page's payload carries series_id; chapters
// come from /chapters/{id} (free) plus /chapters/{id}/paid.
export async function tocWeTriedTls(startUrl) {
  const u = new URL(startUrl);
  // Users paste chapter URLs (/series/<slug>/chapter-1): chapter links are
  // built off the series path, so keeping the chapter segment would make
  // every chapter /chapter-1/chapter-N (404 — 6 failed jobs, 31 Dec 2026).
  const seriesPath = u.pathname.replace(/(\/series\/[^/]+)\/.*$/, '$1').replace(/\/$/, '');
  let html = await smartGetText(startUrl);
  let seriesId = html.match(/series_id[^0-9]{0,8}(\d+)/)?.[1];
  if (!seriesId) {
    try {
      const r = await guardedFetch(startUrl, { headers: DEFAULT_HEADERS });
      if (r.ok) { html = await r.text(); seriesId = html.match(/series_id[^0-9]{0,8}(\d+)/)?.[1]; }
    } catch { /* fall through */ }
  }
  if (!seriesId) return [];
  const api = 'https://api.wetriedtls.com';
  const get = async (path) => {
    const r = await guardedFetch(`${api}${path}`, { headers: { ...DEFAULT_HEADERS, Accept: 'application/json' } });
    if (!r.ok) return null;
    return r.json();
  };
  const byIndex = new Map();
  const addRows = (rows) => {
    for (const c of rows || []) {
      const idx = c.index != null ? parseFloat(c.index) : parseInt(String(c.chapter_name).replace(/\D+/g, ''), 10);
      if (c.chapter_slug && !byIndex.has(idx)) byIndex.set(idx, { url: `${u.origin}${seriesPath}/${c.chapter_slug}`, title: c.chapter_title || c.chapter_name || 'Chapter' });
    }
  };
  const first = await get(`/chapters/${seriesId}?page=1&perPage=100&query=&order=asc`);
  addRows(first?.data);
  const lastPage = first?.meta?.last_page || 1;
  const paths = [];
  for (let p = 2; p <= Math.min(lastPage, 400); p++) paths.push(`/chapters/${seriesId}?page=${p}&perPage=100&query=&order=asc`);
  for (const page of await fetchPagesComplete(paths, 1, get)) addRows(page.data);
  // Paid chapters are paywalled — free sites only, do not merge /paid.
  return [...byIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}
