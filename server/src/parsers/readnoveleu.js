// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { fetchPagesComplete, smartGetText } from "../fetch/http.js";

// --- ReadNovelEU (readnovel.eu): a Next.js app whose novel and chapter
// pages carry their data in __NEXT_DATA__. The generic parser misreads
// the TOC pagination links (/novel/<slug>?page=N#chapters) as chapters
// (it returned 102 "chapters" that were pagination links, not chapters),
// so a dedicated parser is needed.
//   Novel page: /novel/<slug> — pageProps.novel (title, author,
//     chapterCount) and pageProps.toc.items (100 chapters/page:
//     {number, title}). TOC paginates as /novel/<slug>?page=N.
//   Chapter URL: /chapter/<slug>-<number>.
//   Chapter page: pageProps.data.chapter.paragraphs (plain strings = prose).
// Verified live on Renegade Immortal (2090 chapters): TOC 100/page,
// chapter 1 has 100 paragraphs, 3467 words, all clean prose.
export const READNOVELEU_ORIGIN = "https://readnovel.eu";

export function readnovelEuNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Extract and parse the __NEXT_DATA__ JSON blob from a Next.js page. */
export function readnovelEuNextData(html) {
  const m = String(html || "").match(
    /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i
  );
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

export function readnovelEuPageProps(html) {
  const data = readnovelEuNextData(html);
  return data?.props?.pageProps || null;
}

/**
 * The chapter number the title itself states ("Chapter 27 ...", "CH 29").
 * The site's toc item `number` is NOT the reading order — it is the order
 * the chapters were imported, so a novel can arrive rotated (e.g. "The Cop
 * with Supernatural Power" lists number=1 as "Chapter 27" and number=22
 * as "Chapter 1"). The chapter page confirms it: URL ...-22 serves
 * "Chapter 1", URL ...-1 serves "Chapter 27". So the TOC must be ordered
 * by the title's number, while the URL keeps using the item's number
 * (that is how the site addresses the chapter).
 */
export function readnovelEuTitleNumber(title) {
  const m = String(title || "").match(/^\s*(?:chapter|ch)\.?\s*(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

export async function tocReadNovelEu(tocUrl) {
  const slug = readnovelEuNovelSlug(tocUrl);
  if (!slug)
    throw new Error("ReadNovelEU: could not read the novel slug from the URL");
  const base = `${READNOVELEU_ORIGIN}/novel/${encodeURIComponent(slug)}`;
  const firstHtml = await smartGetText(base, 15000, 45000);
  const firstProps = readnovelEuPageProps(firstHtml);
  const firstToc = firstProps?.toc;
  if (!firstToc?.items?.length)
    throw new Error("ReadNovelEU: no chapters found for this novel");
  // The TOC paginates 100/page; read the page list from toc.ranges
  // (fallback: derive it from the novel's chapterCount).
  const ranges = Array.isArray(firstToc.ranges) ? firstToc.ranges : [];
  let maxPage = 1;
  for (const r of ranges)
    if (typeof r?.page === "number") maxPage = Math.max(maxPage, r.page);
  const count = firstProps?.novel?.chapterCount;
  if (typeof count === "number" && count > 0)
    maxPage = Math.max(maxPage, Math.ceil(count / 100));
  const byNumber = new Map();
  const collect = (props) => {
    for (const item of props?.toc?.items || []) {
      const n = item?.number;
      if (typeof n !== "number" || byNumber.has(n)) continue;
      const title = item.title || `Chapter ${n}`;
      // Sort by the number the title states (the true reading order);
      // fall back to the item's number when the title carries none.
      const sortNum = readnovelEuTitleNumber(title) ?? n;
      byNumber.set(n, {
        url: `${READNOVELEU_ORIGIN}/chapter/${encodeURIComponent(slug)}-${n}`,
        title,
        _num: n,
        _sort: sortNum,
      });
    }
  };
  collect(firstProps);
  if (maxPage > 1) {
    const pageUrls = [];
    for (let p = 2; p <= Math.min(maxPage, 400); p++) pageUrls.push(`${base}?page=${p}`);
    const htmls = await fetchPagesComplete(pageUrls, 4, (u) => smartGetText(u, 15000, 45000));
    for (const html of htmls) {
      if (!html) continue;
      collect(readnovelEuPageProps(html));
    }
  }
  const out = [...byNumber.values()].sort(
    (a, b) => a._sort - b._sort || a._num - b._num
  );
  if (!out.length)
    throw new Error("ReadNovelEU: no chapters found for this novel");
  return out;
}

export async function bodyReadNovelEu(chapterUrl) {
  const html = await smartGetText(chapterUrl, 15000, 45000);
  const props = readnovelEuPageProps(html);
  const paras = props?.data?.chapter?.paragraphs || [];
  const texts = paras
    .map((p) => (typeof p === "string" ? p : p?.text || ""))
    .map((t) => t.replace(/\u00a0/g, " ").replace(/[\u200c\u200d\ufeff]/g, "").trim())
    .filter(Boolean);
  if (!texts.length)
    throw new Error("ReadNovelEU: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

/** Novel meta (title/author/description/cover) from the novel page's __NEXT_DATA__. */
export async function readnovelEuMeta(tocUrl) {
  const slug = readnovelEuNovelSlug(tocUrl);
  if (!slug) return null;
  const html = await smartGetText(
    `${READNOVELEU_ORIGIN}/novel/${encodeURIComponent(slug)}`,
    15000,
    45000
  );
  const novel = readnovelEuPageProps(html)?.novel;
  if (!novel?.title) return null;
  return {
    title: novel.title || "",
    author: novel.author?.name || "",
    cover: novel.coverKey
      ? `https://cdn.wuxiaworld.eu/${novel.coverKey}-480.webp`
      : "",
    description: String(novel.description || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  };
}
