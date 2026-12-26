// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- Archive of Our Own: chapter index ---

// --- Parahumans (Worm): the /table-of-contents/ page links chapters in two
// URL styles — category paths for the early arcs
// (/category/stories-arcs-1-10/arc-1-gestation/1-01/) and dated permalinks
// for the rest (/2012/06/30/plague-12-2/). The generic link sweep only
// clusters one style and returns a small slice, so collect both, in
// document order, from the page's .entry-content.
export async function tocParahumans(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const root = doc.querySelector(".entry-content") || doc;
  const seen = new Set();
  const out = [];
  root.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href") || "";
    let abs;
    try {
      abs = new URL(href, url).href;
    } catch {
      return;
    }
    if (!/parahumans\.wordpress\.com\/(category\/stories|20\d{2}\/)/.test(abs)) return;
    if (seen.has(abs)) return;
    seen.add(abs);
    const title =
      (a.textContent || "").replace(/\s+/g, " ").trim() ||
      abs.split("/").filter(Boolean).pop() ||
      "";
    out.push({ url: abs, title });
  });
  return out;
}
