// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

export async function tocFanfictionsFr(url) {
  let tocUrl = url.split("#")[0].replace(/\/$/, "");
  if (!tocUrl.endsWith("/chapters.html")) {
    const m = tocUrl.match(/^(https?:\/\/[^/]+\/fanfictions\/[^/]+\/\d+_[^/]+)/);
    if (!m) throw new Error("Fanfictions.fr: no story id in URL");
    tocUrl = `${m[1]}/chapters.html`;
  }
  const doc = parseHtml(await getText(tocUrl));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(tocUrl, a.getAttribute("href") || "");
    if (!href.endsWith("/lire.html") || seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, title: textOf(a) || `Chapter ${out.length + 1}` });
  });
  if (!out.length) throw new Error("Fanfictions.fr: no chapters found");
  return out;
}
