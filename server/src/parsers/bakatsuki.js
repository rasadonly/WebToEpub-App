// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- Baka-Tsuki (MediaWiki): a series page links its chapter subpages
// "<Series>:Volume<N>_<Part>" in reading order inside .mw-parser-output.
// The compiled ":Volume_N" full-text pages and illustration/registration
// subpages are excluded; without this the generic sweep drowns in wiki links.
export async function tocBakaTsuki(startUrl) {
  const u = new URL(startUrl);
  const series = (u.searchParams.get("title") || "").trim();
  if (!series) return [];
  const doc = parseHtml(await getText(startUrl));
  const root = doc.querySelector(".mw-parser-output") || doc;
  const seen = new Set();
  const out = [];
  root.querySelectorAll("a[href]").forEach((a) => {
    // Routes that come back through a rewriting proxy carry proxy-wrapped
    // hrefs; unwrap before matching (the decoded target also has "&amp;"
    // from the proxy's double-encoding normalized by the URL parser below).
    const href = unwrapProxyUrl(a.getAttribute("href") || "").replace(/&amp;/g, "&");
    if (!href.includes("index.php?title=")) return;
    let abs, t;
    try {
      const x = new URL(href, u.origin);
      if (x.searchParams.has("action")) return;
      t = x.searchParams.get("title") || "";
      abs = x.href;
    } catch { return; }
    if (!t.startsWith(series + ":")) return;
    if (/:Volume_?\d+$/.test(t)) return; // compiled full-text page duplicates its chapters
    if (/Illustrations|Registration|Guideline/i.test(t)) return;
    const label = (a.textContent || "").trim();
    if (/^full text$/i.test(label)) return;
    if (seen.has(abs)) return;
    seen.add(abs);
    const sub = t.slice(series.length + 1);
    const vm = sub.match(/^Volume_?(\d+)_(.+)$/);
    const title = vm
      ? `Volume ${vm[1]} – ${label || vm[2].replace(/_/g, " ")}`
      : (label || sub.replace(/_/g, " "));
    out.push({ title, url: abs });
  });
  return out;
}
