// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { guardedFetch } from "../fetch/guard.js";
import { bodyGeneric } from "../fetch/generic.js";
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { UA } from "../fetch/http.js";

// --- ixdzs8.com: chapter pages sit behind a JS browser-verification stub
// ("let token = ...; location = ?challenge=<token>") that also sets session
// cookies. Replay the redirect manually in one session to get the real page.
export async function bodyIxdzs8(url) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  try {
    const r1 = await guardedFetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
    let html = await r1.text();
    const token = html.match(/let token\s*=\s*"([^"]+)"/)?.[1];
    if (token && html.length < 3000) {
      const cookies = (r1.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
      const sep = url.includes('?') ? '&' : '?';
      const r2 = await guardedFetch(`${url}${sep}challenge=${encodeURIComponent(token)}`, {
        headers: { 'User-Agent': UA, ...(cookies ? { Cookie: cookies } : {}) },
        redirect: 'follow',
      });
      const h2 = await r2.text();
      if (h2.length > html.length) html = h2;
    }
    if (html.length >= 3000) return extractWithSelector(parseHtml(html), 'article.page-content > section, section');
  } catch { /* fall through */ }
  return bodyGeneric(url, 'section');
}
