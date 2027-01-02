// Libread (libread.com, FreeWebNovel-family layout).
//
// The book page server-renders one range of 40 chapters in ul#idData and
// links the other ranges at /libread/{slug}-{id}/{n}. The range <select>
// (#indexselect, options "C.1 - C.40" … "C.201 - C.234") and the "Last"
// pager link state the total range count outright.
//
// Why this used to run 80 pages / ~105 s and fail "no end page within 80
// pages" (verified live 2 Jan 2027, Jobless Reincarnation, 6 ranges):
// ranges past the end do not 404 or come back empty — the site clamps
// them to the LAST range (/7 and /80 both serve range 6's chapters).
// The old speculative walk judged a page by "chapters not on page 1", so
// every clamped repeat looked new and the end never showed. Fixes:
//   1. Read the stated total (select/Last) and crawl exactly that many
//      ranges with tocPaginated — no speculation, ordered early emit.
//   2. If no total is stated, judge a page against every chapter seen
//      so far (not just page 1), so a clamped repeat reads as the end.
//   3. Collect only ul#idData when present: the page also carries a
//      "Latest Chapters" list and a "Read first" link, which polluted
//      the first batch with out-of-order duplicates.
import { smartGetText, tocPaginated } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

const chapNum = (href) => parseInt(href.match(/chapter-0*(\d+)/)?.[1] || "0", 10);

/** Book path from a book, range (/2) or chapter (/chapter-03) address. */
export function libreadBookPath(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  if (parts.length > 1 && (/^\d+$/.test(parts.at(-1)) || /^chapter-/i.test(parts.at(-1))))
    parts.pop();
  return "/" + parts.join("/");
}

function collectRange(html, base, bookPath) {
  // Prefer the range list itself; fall back to every chapter link of
  // this book (older/proxied markup without the id).
  const start = html.search(/id=["']idData["']/i);
  let segment = html;
  if (start >= 0) {
    const end = html.indexOf("</ul>", start);
    segment = html.slice(start, end > start ? end : undefined);
  }
  const byUrl = new Map();
  for (const item of regexLinks(segment, base, /\/chapter-\d+/)) {
    if (!item.url.includes(bookPath + "/chapter-")) continue;
    // "Read first" duplicates chapter 1 under a useless title; the
    // longest title for a URL wins.
    const prev = byUrl.get(item.url);
    if (!prev || (item.title || "").length > (prev.title || "").length)
      byUrl.set(item.url, item);
  }
  return [...byUrl.values()].sort((a, b) => chapNum(a.url) - chapNum(b.url));
}

/** Stated range count from the range select / Last link, or null. */
function statedRanges(html, bookPath) {
  let total = 0;
  const esc = bookPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const m of html.matchAll(new RegExp(`${esc}/(\\d+)["'\\s>]`, "g")))
    total = Math.max(total, parseInt(m[1], 10));
  // A rewriting proxy percent-encodes the range addresses (?url=…%2F2).
  const enc = encodeURIComponent(bookPath).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const m of html.matchAll(new RegExp(`${enc}%2F(\\d+)`, "gi")))
    total = Math.max(total, parseInt(m[1], 10));
  // The select's first option is the bare book path (range 1); a select
  // with options but no numbered value still proves there is 1 range.
  if (!total && /id=["']indexselect["']/i.test(html)) total = 1;
  return total || null;
}

export async function tocLibread(startUrl, ctx = null) {
  const u = new URL(startUrl);
  const bookPath = libreadBookPath(startUrl);
  const bookUrl = `${u.origin}${bookPath}`;
  const firstHtml = await smartGetText(bookUrl);
  const firstItems = collectRange(firstHtml, bookUrl, bookPath);
  if (!firstItems.length) return [];
  const totalPages = statedRanges(firstHtml, bookPath);
  if (totalPages === 1) {
    try { ctx?.emit?.(firstItems, { pagesDone: 1, pagesTotal: 1 }); } catch { /* preview only */ }
    return firstItems;
  }
  // Seen across ALL pages (seeded with range 1): a clamped repeat of the
  // last range then counts 0 new chapters, which is the end signal when
  // the site states no total.
  const seen = new Set(firstItems.map((i) => i.url));
  const items = await tocPaginated({
    ctx, host: u.hostname, label: "Libread chapter list",
    firstItems, firstPage: 1, totalPages,
    // A stated total is authoritative even past the old 80-range cap
    // (80 ranges = 3,200 chapters); unknown totals keep a sane cap.
    maxPages: totalPages ? Math.max(80, totalPages) : 200,
    loadPage: (n) => smartGetText(`${bookUrl}/${n}`)
      .catch((e) => { if (n > 2 && e?.status === 404) return ""; throw e; }),
    collect: (html) => {
      const found = html ? collectRange(html, bookUrl, bookPath) : [];
      let fresh = 0;
      for (const it of found) if (!seen.has(it.url)) { seen.add(it.url); fresh++; }
      return { items: found, rawCount: fresh };
    },
  });
  return items.slice().sort((a, b) => chapNum(a.url) - chapNum(b.url));
}
