// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { getText, tocPaginated } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Naver Webnovel (novel.naver.com): the series list paginates with
// ?novelId={id}&page={n}, 10 episodes per page, newest first.
export async function tocNaver(startUrl) {
  const u = new URL(startUrl);
  const novelId = u.searchParams.get('novelId');
  if (!novelId) return [];
  const volOf = (href) => parseInt(new URL(href, u.origin).searchParams.get('volumeNo') || '0', 10);
  const byVol = new Map();
  const collect = (html) => {
    const items = regexLinks(html || '', u.origin, /\/webnovel\/detail/)
      .filter((i) => i.url.includes(`novelId=${novelId}`) && i.url.includes('volumeNo='));
    return { items, rawCount: items.filter((i) => !byVol.has(i.url)).length };
  };
  const loadPage = (page) => getText(`${u.origin}/webnovel/list?novelId=${novelId}&page=${page}`)
    .catch((e) => { if (page > 2 && e?.status === 404) return ''; throw e; });
  const first = collect(await loadPage(1).catch(() => ''));
  for (const i of first.items) byVol.set(i.url, i);
  if (byVol.size) {
    const items = await tocPaginated({
      host: u.hostname, firstItems: [], firstPage: 1, maxPages: 200, dedupe: false, loadPage, collect,
    });
    for (const i of items) if (!byVol.has(i.url)) byVol.set(i.url, i);
  }
  return [...byVol.values()].sort((a, b) => volOf(a.url) - volOf(b.url));
}
