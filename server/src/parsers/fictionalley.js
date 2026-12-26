// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

export async function tocFictionalley(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^(\/authors\/[^/]+\/)([^/]+)\.html$/);
  if (!m) throw new Error("FictionAlley: no story file in URL");
  const dir = m[1];
  const slug = m[2];
  const doc = parseHtml(await getText(url));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    let hm;
    try {
      hm = new URL(href).pathname.match(/^(\/authors\/[^/]+\/)([^/]+)\.html$/);
    } catch {
      return;
    }
    if (!hm || hm[1] !== dir || hm[2] === slug || !hm[2].startsWith(slug)) return;
    if (seen.has(href)) return;
    seen.add(href);
    const num = Number((hm[2].match(/(\d+)/) || [])[1] || 0);
    out.push({ url: href, title: textOf(a) || hm[2], _num: num, _name: hm[2] });
  });
  out.sort((x, y) => x._num - y._num || x._name.localeCompare(y._name));
  if (!out.length) throw new Error("FictionAlley: no chapter files found");
  return out.map(({ url, title }) => ({ url, title }));
}
