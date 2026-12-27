// Raei Novels (raeinovels.com): a Vite SPA — every page is an empty
// shell, so the generic extractor found no chapter text at all (13 prod
// error jobs, 27 Dec 2026). Content comes from its open API (the same
// one the vendored plugin parser uses):
//   GET api.raeinovels.com/novels/<slug>?public=true
//     -> data.initialChapterNumber, data.stats.lastPostedChapterNumber
//   GET api.raeinovels.com/novels/<slug>/chapters/<n>?public=true
//     -> data.chapterContentMarkdown
// Premium tiers read chapters ahead of the public release; the public
// API only serves posted chapters, and the TOC stops at
// lastPostedChapterNumber so premium chapters are never listed.
import { getJson } from "../fetch/http.js";
import { markdownToHtml } from "./_shared.js";

export const RAEI_API = "https://api.raeinovels.com";

export function raeiSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? m[1] : null;
}

export async function tocRaeiNovels(tocUrl) {
  const slug = raeiSlug(tocUrl);
  if (!slug) return [];
  const meta = await getJson(`${RAEI_API}/novels/${slug}?public=true`);
  const start = meta?.data?.initialChapterNumber;
  const last = meta?.data?.stats?.lastPostedChapterNumber;
  if (typeof start !== "number" || typeof last !== "number" || last < start) return [];
  const items = [];
  for (let n = start; n <= last; n++)
    items.push({ url: `https://raeinovels.com/novel/${slug}/${n}`, title: `Chapter ${n}` });
  return items;
}

export async function bodyRaeiNovels(chapterUrl) {
  const slug = raeiSlug(chapterUrl);
  const num = String(chapterUrl || "").match(/\/(\d+)\/?(?:[?#].*)?$/)?.[1];
  if (!slug || num === undefined) throw new Error("Raei Novels chapter address not recognised");
  const payload = await getJson(`${RAEI_API}/novels/${slug}/chapters/${num}?public=true`);
  const md = payload?.data?.chapterContentMarkdown;
  if (!md || !String(md).trim())
    throw new Error("Raei Novels chapter has no readable content (premium or not posted yet)");
  return markdownToHtml(md);
}
