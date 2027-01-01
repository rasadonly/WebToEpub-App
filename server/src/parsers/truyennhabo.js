// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { plainText } from "../fetch/html.js";
import { DEFAULT_HEADERS, incompleteError, smartGetText, tocPaginated } from "../fetch/http.js";

// --- TruyenNhabo (truyennhabo.com): a Blogger blog; each series is a
// label. Derive the series label from a chapter post (reader nav carries
// data-label), then enumerate the label feed (newest-first JSON), keeping
// the "Chapter NN" posts in numeric order.
export async function tocTruyenNhabo(startUrl) {
  const u = new URL(startUrl);
  let label = u.pathname.match(/\/search\/label\/([^/]+)/)?.[1] ? decodeURIComponent(u.pathname.match(/\/search\/label\/([^/]+)/)[1]) : null;
  if (!label) {
    const html = await smartGetText(startUrl);
    label = plainText(html.match(/data-label=['"]([^'"]+)['"]/)?.[1]
      || html.match(/<title>([^<]+?)\s*-\s*Chapter/i)?.[1]) || null;
  }
  if (!label) return [];
  const loadPage = async (page) => {
    const startIndex = (page - 1) * 500 + 1;
    const r = await fetch(`https://www.truyennhabo.com/feeds/posts/default/-/${encodeURIComponent(label)}?alt=json&max-results=500&start-index=${startIndex}`, { headers: { ...DEFAULT_HEADERS, Accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  const collect = (j) => {
    const entries = j?.feed?.entry || [];
    const items = entries.flatMap((e) => {
      const title = e.title?.$t || '';
      const href = (e.link || []).find((l) => l.rel === 'alternate')?.href;
      const num = title.match(/chapter\s*(\d+(?:[.,]\d+)?)/i)?.[1];
      return href && num ? [{ url: href, title, n: parseFloat(num.replace(",", ".")) }] : [];
    });
    return { items, rawCount: entries.length };
  };
  const first = collect(await loadPage(1).catch(() => loadPage(1)).catch((e) => { throw incompleteError('chapter list: feed could not be loaded', e); }));
  const out = first.rawCount < 500 ? first.items : await tocPaginated({
    host: u.hostname, firstItems: first.items, maxPages: 4, pageSize: 500, loadPage, collect, dedupe: false,
  });
  return out.sort((a, b) => a.n - b.n).map(({ url, title }) => ({ url, title }));
}
