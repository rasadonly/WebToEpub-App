// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { getText, smartGetText } from "../fetch/http.js";

// --- ReadAllNovel.online ---
// The novel page server-renders the FULL chapter list: /novel/<slug> has
// every /novel/<slug>/chapter/<n> link (verified: A Court Of Lost Stars,
// 1,232 chapters, contiguous 1..1232). Chapter prose lives in
// .reader-content. The site's search API (/api.php?endpoint=search and
// /api/search) 404s server-side, so there is no dedicated server search
// here — the generic engine search covers it.
export const READALLNOVEL_ORIGIN = "https://readallnovel.online";

export function readAllNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

export async function tocReadAllNovel(url) {
  const slug = readAllNovelSlug(url);
  if (!slug)
    throw new Error(
      "ReadAllNovel: could not read the novel slug from the URL"
    );
  // The novel page is large (~430 KB) and the site is slow to answer
  // (~7 s), so allow a longer per-attempt timeout than the 7 s default.
  const doc = parseHtml(
    await smartGetText(`${READALLNOVEL_ORIGIN}/novel/${slug}`, 15000, 45000)
  );
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    const m = href.match(
      new RegExp(`/novel/${slug}/chapter/(\\d+)(?:[/?#]|$)`, "i")
    );
    if (!m) continue;
    const abs = absoluteUrl(READALLNOVEL_ORIGIN, href);
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push({
      url: abs,
      title: (a.textContent || "").trim() || `Chapter ${m[1]}`,
      _num: parseInt(m[1], 10),
    });
  }
  if (!out.length)
    throw new Error("ReadAllNovel: no chapters found for this novel");
  out.sort((x, y) => (x._num ?? 0) - (y._num ?? 0));
  return out;
}

export async function bodyReadAllNovel(url) {
  const doc = parseHtml(await getText(url));
  const content = extractWithSelector(doc, ".reader-content");
  if (!content || content.replace(/<[^>]+>/g, "").trim().length < 30)
    throw new Error("ReadAllNovel: this chapter has no readable content");
  return content;
}
