// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { bodyGeneric } from "../fetch/generic.js";
import { smartGetText } from "../fetch/http.js";

// --- Piaotia (piaotia.com / ptwxz.com): chapter prose has no container at
// all — paragraphs are direct <body> children between div.toplink and
// div.bottomlink. Slice that region and strip the remaining furniture.
export async function bodyPiaotia(url) {
  try {
    const html = await smartGetText(url);
    const startM = html.match(/<div class="toplink">/.source ? /<div class="toplink">[\s\S]*?<\/div>/ : null);
    const start = startM ? startM.index + startM[0].length : 0;
    let end = html.indexOf('<div class="bottomlink"', start);
    if (end < 0) end = html.indexOf('<!--', start);
    if (end > start) {
      const slice = html.slice(start, end)
        .replace(/<table[\s\S]*?<\/table>/gi, '')
        .replace(/<center>[\s\S]*?<\/center>/gi, '');
      const text = slice.replace(/<[^>]+>/g, '').trim();
      if (text.length > 300) return `<div>${slice}</div>`;
    }
  } catch { /* fall through */ }
  return bodyGeneric(url, 'body');
}
