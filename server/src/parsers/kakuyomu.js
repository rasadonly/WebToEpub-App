// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { linksFrom } from "../fetch/generic.js";
import { parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- Kakuyomu (kakuyomu.jp): JSON in __NEXT_DATA__ ---
export async function tocKakuyomu(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  try {
    const nd = doc.querySelector('script#__NEXT_DATA__')?.textContent;
    if (nd) {
      const data = JSON.parse(nd);
      const work = Object.values(data?.props?.pageProps?.__APOLLO_STATE__ || {})
        .find(v => v?.__typename === 'Work');
      const episodes = Object.values(data?.props?.pageProps?.__APOLLO_STATE__ || {})
        .filter(v => v?.__typename === 'Episode' && v?.title);
      const workId = url.match(/works\/(\d+)/)?.[1];
      if (episodes.length) return episodes.map(e => ({
        url: `https://kakuyomu.jp/works/${workId}/episodes/${e.id?.split(':').pop() || e.id}`,
        title: e.title || ''
      }));
    }
  } catch {}
  // Fallback: scrape episode links
  return linksFrom(html, url, 'a[href*="/episodes/"]');
}
