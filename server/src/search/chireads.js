// chireads catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// Search chireads.com (French): GET /search?x=0&y=0&name=<query>.
// Results are div#content li a rows (title in the aria-label, link to
// /category/translatedtales/<slug>/ or /category/original/<slug>/).
// Verified live 2026-12-06: "Nécromancien !" returns the novel;
// nonsense "zzzzqqqq" shows "Aucune donnée n'est trouvée" and no rows.
export async function searchChireads(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://chireads.com/search?x=0&y=0&name=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("div#content li a")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (raw.startsWith("/")) raw = "https://chireads.com" + raw;
    const m = raw.match(/chireads\.com\/category\/(translatedtales|original)\/([^/?#]+)\/?(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://chireads.com/category/${m[1]}/${m[2]}/`;
    if (seen.has(abs)) continue;
    const title =
      ((a.getAttribute("aria-label") || "").trim() ||
        (a.textContent || "").trim().split("|")[0].trim());
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "French", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}
