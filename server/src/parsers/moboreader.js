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
  const links = [];
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    const cm = href.match(/\/readBook\/(\d+)\/(\d+)\//);
    if (!cm || cm[1] !== bookId) return;
    const title = textOf(a);
    const nm = title.match(/Chapter\s+(\d+)/i);
    links.push({ url: href, title, num: nm ? Number(nm[1]) : null });
  });
  // "Read Now" and "Continue Reading" buttons repeat chapters from the list.
  const listed = links.filter((l) => !/^(read now|(start|continue) reading)$/i.test(l.title));
  const rows = listed.length ? listed : links;
  const numbered = new Set(rows.filter((l) => l.num !== null).map((l) => l.url));
  const byKey = new Map();
  // Walked backwards so an unnumbered chapter (a prologue) sorts just before
  // the numbered one after it, and the first of two duplicates wins.
  let next = Infinity;
  for (const l of rows.reverse()) {
    if (l.num !== null) byKey.set((next = l.num), { ...l, at: l.num });
    else if (!numbered.has(l.url)) byKey.set(l.url, { ...l, at: next - 0.5 });
  }
  const out = [...byKey.values()]
    .reverse()
    .sort((x, y) => x.at - y.at || 0)
    .map(({ url, title }, i) => ({ url, title: title || `Chapter ${i + 1}` }));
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
