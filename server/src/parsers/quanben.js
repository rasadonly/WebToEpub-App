// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { guardedFetch } from "../fetch/guard.js";
import { bodyGeneric } from "../fetch/generic.js";
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { UA } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Quanben (quanben.io): the app's proxy routes barely answer this host
// (direct fetches work instantly). Book pages are shells; the list page
// shows head+tail chapter blocks and the URLs are purely sequential
// /n/{slug}/{n}.html, so synthesize the middle from the tail's max.
export async function tocQuanben(startUrl) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const u = new URL(startUrl);
  const slug = u.pathname.match(/\/n\/([a-z0-9-]+)/i)?.[1];
  if (!slug) return [];
  const r = await guardedFetch(`${u.origin}/n/${slug}/list.html`, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const html = await r.text();
  const titled = new Map();
  let max = 0;
  for (const item of regexLinks(html, u.origin, /\.html$/)) {
    const n = parseInt(item.url.match(new RegExp(`/n/${slug}/(\\d+)\\.html$`))?.[1] || '0', 10);
    if (n) { titled.set(n, item); if (n > max) max = n; }
  }
  if (!max) return [...titled.values()];
  const out = [];
  for (let n = 1; n <= max; n++) out.push(titled.get(n) || { url: `${u.origin}/n/${slug}/${n}.html`, title: `Chapter ${n}` });
  return out;
}

export async function bodyQuanben(url) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  try {
    const r = await guardedFetch(url, { headers: { 'User-Agent': UA } });
    if (r.ok) {
      const html = await r.text();
      const out = extractWithSelector(parseHtml(html), 'div#content, div.articlebody');
      if (out && out.replace(/<[^>]+>/g, '').trim().length > 200) return out;
    }
  } catch { /* fall through */ }
  return bodyGeneric(url, 'div#content');
}
