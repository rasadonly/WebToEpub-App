// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { incompleteError, smartGetText, tocPaginated } from "../fetch/http.js";

// --- MVLEmpyr (mvlempyr.com/.io): the Webflow book page carries only a
// #novel-code; the chapter list lives in a backend WordPress whose tag id
// is 7^code mod 1999999997 (the site's own JS computes it the same way).
export async function tocMvlempyr(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const code = html.match(/id="novel-code"[^>]*>\s*(\d+)/)?.[1] ||
    html.match(/novel-code[^0-9]{0,20}(\d{3,})/)?.[1];
  if (!code) return [];
  let tag = 1n;
  const base = 7n, mod = 1999999997n;
  let exp = BigInt(code);
  let b = base % mod;
  while (exp > 0n) { if (exp & 1n) tag = (tag * b) % mod; b = (b * b) % mod; exp >>= 1n; }
  const api = 'https://chap.heliosarchive.online/wp-json/wp/v2/posts';
  const loadPage = async (page) => {
    const r = await fetch(`${api}?tags=${tag}&per_page=500&page=${page}`, { headers: { Accept: 'application/json' } });
    if (r.status === 400 && page > 1) return { posts: [], totalPages: page - 1 }; // past the last page
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return { posts: await r.json(), totalPages: parseInt(r.headers.get('x-wp-totalpages') || '1', 10) };
  };
  const collect = ({ posts }) => ({
    rawCount: Array.isArray(posts) ? posts.length : 0,
    items: (Array.isArray(posts) ? posts : []).flatMap((p) => {
      const n = parseFloat(p?.acf?.chapter_number ?? ''); // 0 is a prologue, 10.5 an extra
      return Number.isNaN(n) ? [] : [{ url: `${u.origin}/chapter/${code}-${n}`, title: String(p?.acf?.ch_name || `Chapter ${n}`), _num: n }];
    }),
  });
  const first = await loadPage(1).catch(() => loadPage(1)).catch((e) => { throw incompleteError('chapter list: first page could not be loaded', e); });
  const items = await tocPaginated({
    host: 'chap.heliosarchive.online', firstItems: collect(first).items,
    totalPages: Math.min(40, first.totalPages || 1), loadPage, collect, dedupe: false,
  });
  const byNum = new Map(items.map((i) => [i._num, i]));
  return [...byNum.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => ({ url: v.url, title: v.title }));
}
