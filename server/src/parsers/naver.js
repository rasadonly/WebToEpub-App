// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { getText, retryTocPage } from "../fetch/http.js";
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
    let found = 0;
    for (const item of regexLinks(html, u.origin, /\/webnovel\/detail/)) {
      if (item.url.includes(`novelId=${novelId}`) && item.url.includes('volumeNo=') && !byVol.has(item.url)) {
        byVol.set(item.url, item); found++;
      }
    }
    return found;
  };
  const firstHtml = await retryTocPage(() => getText(`${u.origin}/webnovel/list?novelId=${novelId}&page=1`), 0);
  if (firstHtml) collect(firstHtml);
  for (let start = 2; start <= 200 && byVol.size; start += 8) {
    const pages = Array.from({ length: Math.min(8, 201 - start) }, (_, i) => start + i);
    const htmls = await Promise.all(pages.map((page, i) =>
      retryTocPage(() => getText(`${u.origin}/webnovel/list?novelId=${novelId}&page=${page}`).catch((e) => { if (i && e?.status === 404) return ''; throw e; }), byVol.size)));
    let added = 0, ended = false;
    for (const h of htmls) { const n = h ? collect(h) : 0; added += n; if (!n) ended = true; }
    if (!added || ended) break;
  }
  return [...byVol.values()].sort((a, b) => volOf(a.url) - volOf(b.url));
}
