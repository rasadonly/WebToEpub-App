// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText, tocPaginated } from "../fetch/http.js";

// --- Syosetu (ncode.syosetu.com): episode list on TOC page ---
// Paginated: the TOC lists 100 episodes per page (?p=2, ?p=3, …).
// Fetching only page 1 capped every book at 100 chapters (seen
// on production 2026-11-01: Re:Zero showed 100 of 799) — so walk
// pages until one yields no new episode links (max 50 pages,
// matching the Translate Me Space's dedicated adapter).
export async function tocSyosetuPages(origin, ncode, ctx = null) {
  const collect = (html, page = 1) => {
    const doc = parseHtml(html || '');
    const items = [];
    const seen = new Set();
    const push = (a) => {
      const href = a.getAttribute('href');
      if (!href) return;
      const url = absoluteUrl(origin, href);
      if (seen.has(url)) return;
      seen.add(url);
      items.push({ url, title: textOf(a) });
    };
    doc.querySelectorAll('a.p-eplist__subtitle[href]').forEach(push);
    if (!items.length) doc.querySelectorAll('dl.novel_sublist2 dd.subtitle a, dl.novel_sublist a').forEach(push);
    return { items, rawCount: items.length, hasMore: !!doc.querySelector(`a[href$="?p=${page + 1}"]`) };
  };
  const loadPage = (p) => getText(p === 1 ? `${origin}/${ncode}/` : `${origin}/${ncode}/?p=${p}`)
    .catch((e) => { if (p > 1 && e?.status === 404) return ''; throw e; });
  const first = collect(await loadPage(1));
  if (!first.items.length) return [];
  // Unknown total (100/page): speculative batches stop at first empty.
  return tocPaginated({
    ctx, host: new URL(origin).hostname, firstItems: first.items, maxPages: 50, loadPage, collect, firstHasMore: first.hasMore,
  });
}

export async function tocSyosetu(url, ctx = null) {
  const u = new URL(url);
  const ncode = u.pathname.split('/').filter(Boolean)[0];
  return tocSyosetuPages('https://ncode.syosetu.com', ncode, ctx);
}

// --- Novel18 (adult syosetu, same structure) ---
export async function tocNovel18(url, ctx = null) {
  const u = new URL(url);
  const ncode = u.pathname.split('/').filter(Boolean)[0];
  return tocSyosetuPages('https://novel18.syosetu.com', ncode, ctx);
}
