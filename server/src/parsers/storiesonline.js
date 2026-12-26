// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- StoriesOnline.net: numeric chapter TOC ---
export async function tocStoriesOnline(url) {
  const storyId = url.match(/\/s\/(\d+)/)?.[1];
  if (!storyId) return [];
  const tocUrl = `https://storiesonline.net/s/${storyId}`;
  const html = await getText(tocUrl);
  const out = [];
  parseHtml(html).querySelectorAll('a[href*="/s/' + storyId + '/"]').forEach(a => {
    const href = a.getAttribute('href');
    if (href && /\/s\/\d+\/\d+/.test(href)) {
      out.push({ url: absoluteUrl('https://storiesonline.net', href), title: textOf(a) });
    }
  });
  return dedupeByUrl(out);
}
