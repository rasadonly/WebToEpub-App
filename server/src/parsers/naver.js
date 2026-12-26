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
  for (let page = 1; page <= 200; page++) {
    let html;
    html = await retryTocPage(() => getText(`${u.origin}/webnovel/list?novelId=${novelId}&page=${page}`), byVol.size);
    if (!html) break;
    let found = 0;
    for (const item of regexLinks(html, u.origin, /\/webnovel\/detail/)) {
      if (item.url.includes(`novelId=${novelId}`) && item.url.includes('volumeNo=') && !byVol.has(item.url)) {
        byVol.set(item.url, item); found++;
      }
    }
    if (!found) break;
  }
  return [...byVol.values()].sort((a, b) => volOf(a.url) - volOf(b.url));
}
