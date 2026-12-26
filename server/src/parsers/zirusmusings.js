// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { smartGetText } from "../fetch/http.js";

// --- ZirusMusings (zirusmusings.net): only Vol 0 renders as anchors; the
// full list is an embedded JSON blob (volumes[].chapters[] with string ids
// like "119" for main chapters and "0-01" for omake).
export async function tocZirusMusings(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const series = u.pathname.split('/').filter(Boolean).pop();
  const out = [];
  const seen = new Set();
  // The page embeds every series on the site — scope to this series' slug.
  const scoped = new RegExp(`"series":\\s*"${series}","volume":\\s*\\d+,\\s*"chapter":\\s*"([0-9]+(?:-[0-9]+)?)"`, 'g');
  for (const m of html.matchAll(scoped)) {
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ url: `${u.origin}/series/${series}/${id}`, title: id.startsWith('0-') ? `Omake ${id}` : `Chapter ${id}` });
  }
  // "0-01" is a side story (first); "12-1" is a part that follows chapter 12.
  const key = (x) => x.url.split('/').pop().split('-').map(Number);
  return out.sort((a, b) => {
    const [mainA, partA = 0] = key(a), [mainB, partB = 0] = key(b);
    return mainA - mainB || partA - partB;
  });
}
