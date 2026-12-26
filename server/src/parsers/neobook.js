// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { bodyGeneric } from "../fetch/generic.js";
import { smartGetText } from "../fetch/http.js";

// --- Neobook (neobook.org): book and reader pages embed a full state
// object (`var data = {...}`) — the chapters array lists every chapter,
// and the reader page's copy has the requested chapter's complete HTML in
// its entry (loaded:"1"). Parse the embedded JSON; there is no API.
export function neobookData(html) {
  const start = html.indexOf('var data = ');
  if (start < 0) return null;
  const open = html.indexOf('{', start);
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = open; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (!depth) {
      try { return JSON.parse(html.slice(open, i + 1)); } catch { return null; }
    } }
  }
  return null;
}

export async function tocNeobook(startUrl) {
  const u = new URL(startUrl);
  const book = u.pathname.match(/\/book\/([^/]+)/)?.[1] || u.searchParams.get('book');
  if (!book) return [];
  const data = neobookData(await smartGetText(startUrl));
  const chapters = data?.chapters || [];
  return chapters
    .slice()
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
    .map((c) => ({ url: `${u.origin}/reader/?book=${book}&chapter=${c.token}`, title: c.title || `Chapter ${c.sort}` }));
}

export async function bodyNeobook(url) {
  const u = new URL(url);
  const token = u.searchParams.get('chapter');
  const data = neobookData(await smartGetText(url));
  const entry = (data?.chapters || []).find((c) => c.token === token && String(c.loaded) === '1' && (c.data?.html || c.html));
  if (entry) return entry.data?.html || entry.html;
  return bodyGeneric(url, 'div.book-text, article');
}
