// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { plainText } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// --- PawRead (pawread.com): the full chapter list IS in the book page, but
// as onclick divs (goC('id')), not anchors — only "Latest Release" is a link.
// Extract the ids + titles from #chapter-list-1 and synthesize reader URLs.
export async function tocPawRead(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const slug = u.pathname.split('/').filter(Boolean).pop();
  const out = [];
  const region = html.slice(html.indexOf('chapter-list-1'));
  for (const m of region.matchAll(/onclick="goC\('(\d+)'\);?"[\s\S]{0,400}?<span class="c_title">([^<]+)<\/span>/g)) {
    out.push({ url: `${u.origin}/novel/${slug}/${m[1]}.html`, title: plainText(m[2]) });
  }
  return out;
}
