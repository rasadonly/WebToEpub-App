// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- Novel-Bin mirrors (novel-bin.com/.net): no index endpoint exists by
// design ("Showing the first 30 chapters"); chapter URLs are purely
// sequential /novel-bin/{slug}/chapter-{n} and the book page prints the
// total (and links the latest chapter). Synthesize the full list.
export async function tocNovelBinMirror(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const slug = u.pathname.split('/').filter(Boolean).pop();
  if (!slug) return [];
  const titled = new Map();
  let maxSeen = 0;
  // Links to other novels must not add to this one. If no link carries this
  // book's address, the site uses another scheme: keep them all.
  const links = regexLinks(html, u.origin, /\/chapter-\d+$/);
  const own = links.filter((i) => i.url.includes(`/${slug}/chapter-`));
  for (const item of own.length ? own : links) {
    const n = parseInt(item.url.match(/chapter-(\d+)$/)?.[1] || '0', 10);
    if (n) { titled.set(n, item); if (n > maxSeen) maxSeen = n; }
  }
  const printed = parseInt(html.replace(/<[^>]+>/g, ' ').match(/(\d[\d,]*)\s*total/i)?.[1]?.replace(/,/g, '') || '0', 10);
  const total = Math.max(maxSeen, printed);
  if (!total) return [...titled.values()];
  const out = [];
  for (let n = 1; n <= total; n++) {
    out.push(titled.get(n) || { url: `${u.origin}/novel-bin/${slug}/chapter-${n}`, title: `Chapter ${n}` });
  }
  return out;
}
