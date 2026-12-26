// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { linksFrom } from "../fetch/generic.js";
import { smartGetText } from "../fetch/http.js";

// --- XiaXueNovels (xiaxuenovels.xyz): the novel page mixes two chapter URL
// patterns — the original /chapter-N-slug/ (ch 1-23) and the revised
// /bsi-chapter-N-slug/ (ch 16-223) — plus a stray cross-novel link and
// trashed posts. The generic path collects all 244 links, but the list is
// "impure" (stray + trashed), so its AI chapter filter runs and keeps only
// 131-223. Collect both patterns under the novel's own slug, prefer the
// revised pattern on overlap, sort by chapter number. Chapter 54 has no
// valid link on the site (its only link points to another novel), so the
// full list is 1-53 + 55-223 = 222 chapters.
export async function tocXiaxueNovels(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const slug = u.pathname.split("/").filter(Boolean).pop();
  if (!slug) return [];
  const items = linksFrom(html, u.origin, "div.sp-body a").filter((i) => i.url.includes("/" + slug + "/"));
  const byNum = new Map();
  for (const item of items) {
    const m = item.url.match(/(?:bsi-)?chapter-(\d+)[-/]/);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    const revised = item.url.includes("/bsi-chapter-");
    const prev = byNum.get(n);
    if (!prev || (revised && !prev.revised)) {
      byNum.set(n, { url: item.url, title: item.title, revised });
    }
  }
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => ({ url: v.url, title: v.title }));
}
