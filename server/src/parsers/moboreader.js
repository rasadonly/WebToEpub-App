// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { getText, smartGetText } from "../fetch/http.js";

// --- Fanfic partials (wpd.my build, 6 Dec 2026) ---
// Each ships with its caveat handled honestly; see the per-site comments.

// Moboreader: free chapters are 1–5 of 236; ch 6+ are coin-locked. Chapter
// ids are opaque — harvest them from the bookDetail TOC links, never
// construct them. Only ~41 chapter links are listed (1–40 + 236).
export async function tocMoboreader(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/bookDetail\/(\d+)/);
  if (!m) throw new Error("Moboreader: no book id in URL");
  const bookId = m[1];
  const doc = parseHtml(await getText(url));
  const byNum = new Map();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    const cm = href.match(/\/readBook\/(\d+)\/(\d+)\//);
    if (!cm || cm[1] !== bookId) return;
    const title = textOf(a);
    const nm = title.match(/Chapter\s+(\d+)/i);
    const num = nm ? Number(nm[1]) : byNum.size + 1;
    if (!byNum.has(num)) {
      byNum.set(num, { url: href, title: title || `Chapter ${num}`, _num: num });
    }
  });
  const out = [...byNum.values()]
    .sort((x, y) => x._num - y._num)
    .map(({ url, title }) => ({ url, title }));
  if (!out.length) throw new Error("Moboreader: no chapters found");
  return out;
}

export async function bodyMoboreader(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  // Locked chapters still render a ~110-char teaser inside .chapter-content
  // — never ship it. Detection MUST use the lock markers: the words
  // locked/unlock/coin/purchase/vip appear on free pages too (i18n strings
  // embedded in every page), so word matching is useless.
  if (
    doc.querySelector("div.lock-content") ||
    doc.querySelector(".chapter-content.lock-chapter") ||
    (doc.body && (doc.body.textContent || "").includes("—— locked chapter ——"))
  ) {
    const e = new Error(
      "Moboreader: this chapter is locked (coins/app required) — only chapters 1–5 are free"
    );
    e.lockedChapter = true;
    throw e;
  }
  const html = extractWithSelector(doc, ".chapter-content");
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("Moboreader: chapter prose not found");
  }
  return html;
}
