// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { retryTocPage, smartGetText } from "../fetch/http.js";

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
  const byNum = new Map();
  for (let page = 1; page <= 40; page++) {
    const { posts, totalPages } = await retryTocPage(async () => {
      const r = await fetch(`${api}?tags=${tag}&per_page=500&page=${page}`, { headers: { Accept: 'application/json' } });
      if (r.status === 400 && page > 1) return { posts: [], totalPages: 0 }; // past the last page
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return { posts: await r.json(), totalPages: parseInt(r.headers.get('x-wp-totalpages') || '1', 10) };
    }, 1);
    if (!Array.isArray(posts) || !posts.length) break;
    for (const p of posts) {
      const n = parseFloat(p?.acf?.chapter_number ?? ''); // 0 is a prologue, 10.5 an extra
      if (Number.isNaN(n)) continue;
      byNum.set(n, { url: `${u.origin}/chapter/${code}-${n}`, title: String(p?.acf?.ch_name || `Chapter ${n}`) });
    }
    if (page >= totalPages) break;
  }
  return [...byNum.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}
