// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

export async function tocStoriesOfArda(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/story\/(\d+)/);
  if (!m) throw new Error("StoriesOfArda: no story id in URL");
  const id = m[1];
  const doc = parseHtml(await getText(`${u.origin}/story/${id}`));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    if (!href.includes(`/story/${id}/chapter/`) || seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, title: textOf(a) || `Chapter ${out.length + 1}` });
  });
  if (!out.length) throw new Error("StoriesOfArda: no chapters found");
  return out;
}
