// BornToBeNovel (borntobenovel.com): server-rendered pages, but the
// chapter prose is NOT in the HTML — #chapterContent is an empty div and
// the text ships base64-encoded in a script (`const contentData = '...'`)
// as markdown, decoded by page JS. The generic extractor therefore saw an
// empty chapter for every chapter (13 prod error jobs, 27 Dec 2026).
// The novel page carries the full list as `window.chapters = {...}` JSON
// with an is_free flag per chapter; premium chapters decode to a
// subscription placeholder, so only free chapters are listed/read.
import { getText } from "../fetch/http.js";
import { markdownToHtml } from "./_shared.js";

export function borntoChapters(html) {
  const m = String(html || "").match(/window\.chapters\s*=\s*(\{[\s\S]*?\});/);
  if (!m) return [];
  let table;
  try { table = JSON.parse(m[1]); } catch { return []; }
  return Object.entries(table)
    .map(([num, v]) => ({ num: Number(num), url: v?.url || "", free: v?.is_free === true }))
    .filter((c) => Number.isFinite(c.num) && c.url)
    .sort((a, b) => a.num - b.num);
}

export async function tocBornToBeNovel(tocUrl) {
  const html = await getText(tocUrl);
  return borntoChapters(html)
    .filter((c) => c.free)
    .map((c) => ({ url: new URL(c.url, tocUrl).href, title: `Chapter ${c.num}` }));
}

export function borntoChapterText(html) {
  const m = String(html || "").match(/const contentData\s*=\s*'([^']*)'/);
  if (!m || !m[1]) return "";
  return Buffer.from(m[1], "base64").toString("utf8").trim();
}

export async function bodyBornToBeNovel(chapterUrl) {
  const text = borntoChapterText(await getText(chapterUrl));
  if (!text) throw new Error("BornToBeNovel chapter has no readable content");
  if (/available only with premium subscription/i.test(text))
    throw new Error("This chapter is premium-only on BornToBeNovel");
  return markdownToHtml(text);
}
