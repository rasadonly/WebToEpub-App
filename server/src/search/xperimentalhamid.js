// xperimentalhamid catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// Search xperimentalhamid.com (WordPress blog, ~2 novels):
// GET /?s=<query>. Results are /novels/ links to range pages
// ("The Amazing Son in Law Chapter 3001 to 4000") and chapter posts.
// Verified live 2026-12-06: "amazing son in law" returns range pages;
// nonsense returns no /novels/ links. Results are collapsed to one
// entry per novel (URL = the novel's tag page, title from the slug),
// since the TOC is built from the tag via the WP API.
export async function searchXperimentalhamid(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://xperimentalhamid.com/?s=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const small = new Set(["in", "of", "the", "a", "an", "and", "to"]);
  const titleFromSlug = (slug) =>
    slug
      .split("-")
      .map((w, i) => (i > 0 && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
      .join(" ");
  const slugFromUrl = (raw) => {
    let m = raw.match(/chapter-\d+-of-([a-z0-9][a-z0-9\-]*?)-novel-/i);
    if (m) return m[1];
    m = raw.match(/\/([a-z0-9][a-z0-9\-]*?)-novel-chapter-\d+/i);
    if (m) return m[1];
    m = raw.match(/\/([a-z0-9][a-z0-9\-]*?)-chapter-\d+-to-\d+/i);
    if (m) return m[1];
    m = raw.match(/chapter-\d+-to-\d+-of-([a-z0-9][a-z0-9\-]*?)-novel-/i);
    if (m) return m[1];
    m = raw.match(/\/series\/([a-z0-9][a-z0-9\-]*)\/?(?:[?#]|$)/i);
    if (m && m[1] !== "page") return m[1];
    m = raw.match(/\/([a-z0-9][a-z0-9\-]*?)-chapter-\d+-\d+/i);
    if (m) return m[1];
    return null;
  };
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href*=\"/novels/\"], a[href*=\"/series/\"]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (raw.startsWith("/")) raw = "https://xperimentalhamid.com" + raw;
    const slug = slugFromUrl(raw);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({
      title: titleFromSlug(slug),
      url: `https://xperimentalhamid.com/tag/${slug}/`,
      chapters: 0,
      author: "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}
