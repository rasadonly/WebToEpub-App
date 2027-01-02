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

// Paid books/subscriptions in NEO coins (Step 4B, 2 Jan 2027): a paid
// book's introductory chapters are free and its later chapters are
// closed. Only open/free chapters ship — a per-chapter price/lock/
// closed marker excludes that chapter even if a teaser fragment is
// embedded. Book-level price alone does NOT exclude the free intro
// chapters. Field names are checked defensively (the embedded state
// is undocumented); string "0"/"false" never counts as locked.
const truthy = (v) => v === true || v === 1 || v === "1" || v === "true";
export function neobookChapterLocked(c) {
  if (!c || typeof c !== "object") return true;
  if (Number(c.price) > 0 || Number(c.cost) > 0 || Number(c.neo_price) > 0) return true;
  if ([c.closed, c.locked, c.is_locked, c.paid, c.is_paid, c.premium, c.is_premium].some(truthy)) return true;
  if (c.free === false || c.is_free === false || c.open === false || c.is_open === false) return true;
  if (/^(closed|paid|premium|locked|subscription)$/i.test(String(c.access || c.status || c.type || ""))) return true;
  return false;
}

const NEOBOOK_LOCKED = "Neobook chapter is paid/closed (NEO coins) — only free chapters can be converted";

export async function tocNeobook(startUrl) {
  const u = new URL(startUrl);
  const book = u.pathname.match(/\/book\/([^/]+)/)?.[1] || u.searchParams.get('book');
  if (!book) return [];
  const data = neobookData(await smartGetText(startUrl));
  const chapters = data?.chapters || [];
  const free = chapters.filter((c) => c?.token && !neobookChapterLocked(c));
  if (chapters.length && !free.length) {
    throw Object.assign(new Error(NEOBOOK_LOCKED), { lockedChapter: true });
  }
  return free
    .slice()
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
    .map((c) => ({ url: `${u.origin}/reader/?book=${book}&chapter=${c.token}`, title: c.title || `Chapter ${c.sort}` }));
}

export async function bodyNeobook(url) {
  const u = new URL(url);
  const token = u.searchParams.get('chapter');
  const data = neobookData(await smartGetText(url));
  const mine = (data?.chapters || []).find((c) => c.token === token);
  // The requested chapter is marked paid/closed: honest locked error,
  // never its teaser fragment and never a neighbouring chapter as a
  // substitute. (loaded!=="1" alone is ambiguous — the generic page
  // fallback below still handles a chapter that simply isn't embedded.)
  if (mine && neobookChapterLocked(mine)) {
    throw Object.assign(new Error(NEOBOOK_LOCKED), { lockedChapter: true });
  }
  if (mine && String(mine.loaded) === '1' && (mine.data?.html || mine.html)) return mine.data?.html || mine.html;
  return bodyGeneric(url, 'div.book-text, article');
}
