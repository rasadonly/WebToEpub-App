// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- WtNovels (wtnovels.com): book pages embed only first+latest links;
// the complete list is server-rendered at /novels/{slug}/chapters/.
export async function tocWtNovels(startUrl) {
  const u = new URL(startUrl);
  const slug = u.pathname.match(/\/novels\/([a-z0-9-]+)/i)?.[1];
  if (!slug) return [];
  const html = await smartGetText(`${u.origin}/novels/${slug}/chapters/`);
  const items = regexLinks(html, u.origin, new RegExp(`/novels/${slug}/[^/]+-chapter-\\d+(?:[-/?#]|$)`));
  const num = (x) => parseInt(x.url.match(/-chapter-(\d+)(?:[-/?#]|$)/)?.[1] || '0', 10);
  return dedupeByUrl(items).sort((a, b) => num(a) - num(b));
}
