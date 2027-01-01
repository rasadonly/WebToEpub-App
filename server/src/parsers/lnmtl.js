// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { guardedFetch } from "../fetch/guard.js";
import { dedupeByUrl } from "../fetch/generic.js";
import { UA, incompleteError, tocPaginated } from "../fetch/http.js";

// --- LNMTL (lnmtl.com): the book page is a Vue app embedding lnmtl.volumes;
// each volume's chapters paginate as JSON at /chapter?volumeId={id}&page={n}
// (50 per page, rows carry the chapter slug).
export async function tocLnmtl(startUrl, ctx = null) {
  // LNMTL rejects the proxy routes (401/deadline) but serves direct fetches.
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const direct = async (u, json = false) => {
    const r = await guardedFetch(u, { headers: { 'User-Agent': UA, ...(json ? { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } : {}) } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  };
  // www.lnmtl.com answers 401 while the bare domain serves fine — normalize.
  const bare = startUrl.replace('://www.', '://');
  const html = await direct(bare);
  const origin = new URL(bare).origin;
  const volIds = [];
  const vm = html.match(/lnmtl\.volumes\s*=\s*(\[[\s\S]*?\]);/);
  if (vm) {
    try {
      for (const v of JSON.parse(vm[1])) if (v && v.id) volIds.push(v.id);
    } catch { /* fall through */ }
  }
  if (!volIds.length) {
    for (const m of html.matchAll(/"id"\s*:\s*(\d+)[^}]*?"number"\s*:/g)) volIds.push(m[1]);
  }
  const out = [];
  const collect = (data) => ({
    rawCount: (data?.data || []).length,
    items: (data?.data || []).filter((r) => r?.slug)
      .map((r) => ({ url: `${origin}/chapter/${r.slug}`, title: String(r.title || r.name || r.slug) })),
  });
  for (const vid of volIds) {
    const loadPage = async (page) => JSON.parse(await direct(`${origin}/chapter?volumeId=${vid}&page=${page}`, true));
    const first = await loadPage(1).catch(() => loadPage(1)).catch((e) => { throw incompleteError('chapter list: a volume could not be loaded', e); });
    out.push(...await tocPaginated({
      ctx, host: new URL(origin).hostname, firstItems: collect(first).items,
      totalPages: Math.min(60, first?.last_page || 1), loadPage, collect,
    }));
  }
  return dedupeByUrl(out);
}
