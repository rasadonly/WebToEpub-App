// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- ReadNovelMtl (readnovelmtl.com) ---
export async function tocReadNovelMtl(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const origin = new URL(url).origin;
  const menu = doc.querySelector("#chapters") ? doc.querySelector("#chapters").parentElement : doc.querySelector(".accordion");
  let items = [];
  if (menu) {
    menu.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href");
      if (href) {
        items.push({ url: absoluteUrl(origin, href), title: (a.textContent || "").trim() });
      }
    });
  }
  if (!items.length) {
    items = linksFrom(html, origin, ".chapter-list a, .list-chapter a, #idData a, .chapters a, .ch-list a");
  }
  return dedupeByUrl(items);
}

export async function bodyReadNovelMtl(url) {
  const doc = parseHtml(await getText(url));
  return extractWithSelector(doc, "#content, .chapter-content, #chr-content");
}
