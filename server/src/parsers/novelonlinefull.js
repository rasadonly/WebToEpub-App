// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- NovelOnlineFull / similar aggregators with standard HTML list ---
export async function tocNovelOnlineFull(url) {
  const base = url.split('?')[0].replace(/\/$/, '');
  const html = await getText(base);
  const out = [];
  parseHtml(html).querySelectorAll('#list-chapter a[href], ul.list-chapter a[href], .list-chapter a[href]').forEach(a => {
    const href = a.getAttribute('href');
    if (href) out.push({ url: absoluteUrl(base, href), title: textOf(a) });
  });
  return dedupeByUrl(out);
}
