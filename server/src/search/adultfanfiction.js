// adultfanfiction catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// Search adult-fanfiction.org (GET search.php?q=... — the working param is
// q, NOT ?search= which returns the default page. Search lives on the
// per-fandom subdomain, not the portal; the naruto. subdomain is the one
// verified live 2026-12-06, so it is the search scope).
export async function searchAdultfanfiction(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://naruto.adult-fanfiction.org/search.php?q=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    const raw = (a.getAttribute("href") || "").trim();
    const m = raw.match(/story\.php\?no=(\d+)/);
    if (!m) continue;
    const abs = `https://naruto.adult-fanfiction.org/story.php?no=${m[1]}`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}
