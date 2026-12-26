// novelroll catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";
import { NOVELROLL_ORIGIN } from "../parsers/novelroll.js";

/** Search novelroll.com's catalogue via the /book?q=... page. */
export async function searchNovelRoll(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const doc = parseHtml(
    await smartGetText(
      `${NOVELROLL_ORIGIN}/book?q=${encodeURIComponent(q)}`,
      15000,
      45000
    )
  );
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    // Links may be relative (/book/<slug>) or absolute; match the
    // /book/<slug> portion either way.
    const m = href.match(/\/book\/([^/?#]+)(?:[/?#]|$)/i);
    if (!m || /chapter-\d/i.test(href)) continue;
    const slug = decodeURIComponent(m[1]);
    const abs = absoluteUrl(NOVELROLL_ORIGIN, href);
    if (seen.has(abs)) continue;
    // The card link often wraps only an <img> (no text); fall back to
    // the image alt or the link's own title attribute.
    let title = (a.textContent || "").trim();
    if (!title) {
      const img = a.querySelector("img[alt]");
      title = (img?.getAttribute("alt") || "").trim();
    }
    if (!title) title = (a.getAttribute("title") || "").trim();
    if (!title) continue;
    // Image alts read "<Title> webnovel cover" — strip that suffix.
    title = title.replace(/\s+webnovel cover$/i, "").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({
      title,
      url: abs,
      chapters: 0,
      author: "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}
