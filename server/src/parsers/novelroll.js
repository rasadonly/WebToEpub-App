// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { fetchPagesComplete, getText, smartGetText } from "../fetch/http.js";

// --- NovelRoll ---
// Laravel Livewire site. The novel page only renders the first/last few
// chapters; the full list is paginated at /book/<slug>?toc (page 1) and
// ?toc&page=2..N, 1,000 chapters per page (verified: Chaotic Sword God,
// 4,038 chapters across 5 pages). A real chapter link is
// /book/<slug>/chapter-<n>-<title>; the unreleased "forecast" chapter is
// just /book/<slug>/chapter-<n> with no title slug, so requiring the
// trailing hyphen after the number excludes it. Chapter prose lives in
// article.prose. Search is the /book?q=... page.
export const NOVELROLL_ORIGIN = "https://novelroll.com";

export function novelRollSlug(url) {
  const m = String(url || "").match(/\/book\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

export async function tocNovelRoll(url) {
  const slug = novelRollSlug(url);
  if (!slug)
    throw new Error("NovelRoll: could not read the book slug from the URL");
  const out = [];
  const seen = new Set();
  const collect = (html) => {
    const doc = parseHtml(html);
    let added = 0;
    for (const a of doc.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href") || "";
      // Real chapter links are /book/<slug>/chapter-<n>-<title>, but
      // ~106 chapters have no title slug (/book/<slug>/chapter-<n>).
      // Both are real chapters (verified: ch. 2249 loads full prose).
      // The only non-chapter of that shape is the unreleased "forecast":
      // its button reads "When will Chapter N come out ?" and its list
      // entry carries class text-secondary. Exclude both forms.
      const m = href.match(
        new RegExp(`/book/${slug}/chapter-(\\d+)(?:-|[/?#]|$)`, "i")
      );
      if (!m) continue;
      const text = (a.textContent || "").trim();
      const cls = a.getAttribute("class") || "";
      if (/when will chapter \d+ come out/i.test(text)) continue;
      if (/\btext-secondary\b/i.test(cls)) continue;
      const abs = absoluteUrl(NOVELROLL_ORIGIN, href);
      if (seen.has(abs)) continue;
      seen.add(abs);
      out.push({
        url: abs,
        title: text || `Chapter ${m[1]}`,
        _num: parseInt(m[1], 10),
      });
      added++;
    }
    return added;
  };
  const firstHtml = await smartGetText(
    `${NOVELROLL_ORIGIN}/book/${slug}?toc`,
    15000,
    45000
  );
  collect(firstHtml);
  // The ?toc page paginates as ?toc&page=2..N; read the max page from its
  // pagination links, then fetch the rest in parallel.
  let maxPage = 1;
  for (const a of parseHtml(firstHtml).querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    const m = href.match(/[?&]page=(\d+)/i);
    if (m) maxPage = Math.max(maxPage, parseInt(m[1], 10));
  }
  if (maxPage > 1) {
    const pageUrls = [];
    for (let p = 2; p <= Math.min(maxPage, 400); p++)
      pageUrls.push(`${NOVELROLL_ORIGIN}/book/${slug}?toc&page=${p}`);
    const htmls = await fetchPagesComplete(pageUrls, 4, (u) => smartGetText(u, 15000, 45000));
    htmls.forEach((h) => h && collect(h));
  }
  if (!out.length)
    throw new Error("NovelRoll: no chapters found for this book");
  out.sort((x, y) => (x._num ?? 0) - (y._num ?? 0));
  return out;
}

export async function bodyNovelRoll(url) {
  const doc = parseHtml(await getText(url));
  const content = extractWithSelector(doc, "article.prose");
  if (!content || content.replace(/<[^>]+>/g, "").trim().length < 30)
    throw new Error("NovelRoll: this chapter has no readable content");
  return content;
}
