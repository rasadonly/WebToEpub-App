// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- JJ Wuxia Comics (jjwxc.net): Chinese fiction (GBK-encoded server, proxies transcode to UTF-8) ---
export async function tocJjwxc(url) {
  const novelId = new URL(url).searchParams.get('novelid') || url.match(/novelid=(\d+)/)?.[1];
  if (!novelId) return [];
  const tocUrl = `https://www.jjwxc.net/onebook.php?novelid=${novelId}`;
  // getText() uses the Content-Type charset (gb2312 direct, utf-8 via proxy) — both work correctly
  const html = await getText(tocUrl);
  const origin = 'https://www.jjwxc.net';
  const doc = parseHtml(html);
  const out = [];
  doc.querySelectorAll('a[href*="chapterid="]').forEach(a => {
    const href = a.getAttribute('href');
    if (href.includes('report')) return;
    const title = (a.textContent || '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
    if (href && title) out.push({ url: absoluteUrl(origin, href), title });
  });
  return dedupeByUrl(out);
}
