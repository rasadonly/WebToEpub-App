// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { plainText } from "../fetch/html.js";
import { DEFAULT_HEADERS, retryTocPage, smartGetText } from "../fetch/http.js";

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
  const out = [];
  for (let startIndex = 1; startIndex <= 2000; startIndex += 500) {
    const j = await retryTocPage(async () => {
      const r = await fetch(`https://www.truyennhabo.com/feeds/posts/default/-/${encodeURIComponent(label)}?alt=json&max-results=500&start-index=${startIndex}`, { headers: { ...DEFAULT_HEADERS, Accept: 'application/json' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    }, 1);
    const entries = j?.feed?.entry || [];
    if (!entries.length) break;
    for (const e of entries) {
      const title = e.title?.$t || '';
      const href = (e.link || []).find((l) => l.rel === 'alternate')?.href;
      const num = title.match(/chapter\s*(\d+(?:[.,]\d+)?)/i)?.[1];
      if (href && num) out.push({ url: href, title, n: parseFloat(num.replace(",", ".")) });
    }
    if (entries.length < 500) break;
  }
  return out.sort((a, b) => a.n - b.n).map(({ url, title }) => ({ url, title }));
}
