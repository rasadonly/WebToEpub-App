// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

export async function tocPmdfanfiction(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/story\/([^/]+)/);
  if (!m) throw new Error("PMDFanfiction: no story slug in URL");
  const story = m[1];
  const storyUrl = `${u.origin}/story/${story}/`;
  const doc = parseHtml(await getText(storyUrl));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(storyUrl, a.getAttribute("href") || "").split("#")[0];
    const cm = href.match(/^https?:\/\/[^/]+\/story\/([^/]+)\/([^/]+)\/$/);
    if (!cm || cm[1] !== story || seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, title: textOf(a) || cm[2] });
  });
  if (!out.length) throw new Error("PMDFanfiction: no chapters found");
  return out;
}
