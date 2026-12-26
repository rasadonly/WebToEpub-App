// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { guardedFetch } from "../fetch/guard.js";
import { bodyGeneric, linksFrom, tryText } from "../fetch/generic.js";
import { UA, getText } from "../fetch/http.js";

// --- NovelHi / NovelGate family: /ajax/chapter-archive ---
export async function tocNovelHi(url) {
  const html = await getText(url);
  const origin = new URL(url).origin;
  const novelId = html.match(/data-novel-id=["'](\d+)["']/)?.[1] ||
    html.match(/novelId["'\s:=]+(\d+)/)?.[1];
  if (novelId) {
    const ajaxHtml = await tryText(`${origin}/ajax/chapter-archive?novelId=${novelId}`);
    const items = linksFrom(ajaxHtml, origin, 'a[href]');
    if (items.length) return items;
  }
  return linksFrom(html, url, 'ul.list-chapter a, .list-chapter a, #chapter-list a');
}

// --- NovelHi (novelhi.com): chapter pages render a "Loading chapter..."
// shell; the real text comes from a tokenized /content endpoint whose JSON
// payload is ROT13-obfuscated. Tokens are per-page and short-lived, so the
// page and the endpoint are fetched back-to-back in one direct session.
export function rot13(s) {
  return s.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

export async function bodyNovelHi(url) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  try {
    const r = await guardedFetch(url, { headers: { 'User-Agent': UA } });
    const html = await r.text();
    const grab = (id) =>
      html.match(new RegExp(`id="${id}"[^>]*value="([^"]+)"`))?.[1] ||
      html.match(new RegExp(`value="([^"]+)"[^>]*id="${id}"`))?.[1];
    const path = grab('chapterContentPath');
    const token = grab('chapterContentToken');
    if (path && token) {
      const ep = new URL(path, url).href + (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token);
      const r2 = await guardedFetch(ep, { headers: { 'User-Agent': UA, Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } });
      const data = await r2.json().catch(() => null);
      const content = data?.data?.content;
      if (content) return `<div>${rot13(content)}</div>`;
    }
  } catch { /* fall through */ }
  return bodyGeneric(url, '#chr-content, #chapter-content, div.chapter-content');
}
