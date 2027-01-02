// mtl-novel.com catalogue search (2 Jan 2027, live-reader fix round).
// WordPress search: /?s=<query> lists novels as a.list-title links to
// /novel/<slug>/ (verified real query hits, nonsense query returns no
// novel links). Result URLs keep the trailing slash — the site 403s
// slash-less novel URLs.
import { parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";
import { normalizeMtlNovelUrl } from "../parsers/mtl-novel.js";

export async function searchMtlNovel(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const doc = parseHtml(
    await getText(`https://mtl-novel.com/?s=${encodeURIComponent(q)}`)
  );
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a.list-title[href]")) {
    const href = a.getAttribute("href") || "";
    if (!/\/novel\/[^/]+\/?(?:[?#]|$)/.test(href)) continue;
    const url = normalizeMtlNovelUrl(new URL(href, "https://mtl-novel.com/").href, {
      novelPage: true,
    });
    if (seen.has(url)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(url);
    out.push({ title, url, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}
