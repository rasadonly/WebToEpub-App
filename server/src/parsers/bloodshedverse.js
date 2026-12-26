// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- Bloodshedverse (bloodshedverse.com, eFiction 2.x) ---
// Story list: stories.php?go=chapters&no=N (N = story number = first read
// number). Read pages: stories.php?go=read&no=M, prose in .storytext.
// Each read page holds 1–2 chapters ("Chapters 1 and 2", "Chapter 11") —
// one TOC entry per read page, titled from its link text.
export async function tocBloodshedverse(url) {
  const u = new URL(url);
  const no = u.searchParams.get("no");
  if (!no) throw new Error("Bloodshedverse: no story number in URL");
  let chaptersUrl = url;
  if (u.searchParams.get("go") === "read") {
    // A read page: find the chapters-list link on it.
    const doc = parseHtml(await getText(url));
    let found = "";
    doc.querySelectorAll("a[href]").forEach((a) => {
      if (found) return;
      const href = absoluteUrl(url, a.getAttribute("href") || "");
      if (href.includes("stories.php") && href.includes("go=chapters")) found = href;
    });
    chaptersUrl = found || `${u.origin}/stories.php?go=chapters&no=${no}`;
  } else if (u.searchParams.get("go") !== "chapters") {
    chaptersUrl = `${u.origin}/stories.php?go=chapters&no=${no}`;
  }
  const doc = parseHtml(await getText(chaptersUrl));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(chaptersUrl, a.getAttribute("href") || "");
    const m = href.match(/stories\.php\?go=read&no=(\d+)/);
    if (!m || seen.has(m[1])) return;
    seen.add(m[1]);
    out.push({ url: href.split("#")[0], title: textOf(a) || `Part ${out.length + 1}` });
  });
  if (!out.length) throw new Error("Bloodshedverse: no chapters found");
  return out;
}
