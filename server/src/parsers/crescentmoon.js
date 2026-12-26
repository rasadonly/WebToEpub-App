// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- CrescentMoon: the TOC is prose, not a chapter list. Headings read
// "Chapter N : title" and are followed by Part links (or, for single-part
// chapters, the heading itself is the link). The generic sweep returned
// 84 links titled only "Part 1"/"Part 2" starting mid-book, so walk
// .entry-content in document order, naming each link from its heading.
export async function tocCrescentMoon(url) {
  const doc = parseHtml(await getText(url));
  const root = doc.querySelector(".entry-content") || doc;
  const out = [];
  const seen = new Set();
  let heading = "";
  // Order-preserving pass over block elements in document order.
  root.querySelectorAll("p, li, h1, h2, h3, h4").forEach((el) => {
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (/^Chapter\s+\d+\b/.test(text)) {
      heading = text;
      const direct = el.querySelector("a[href]");
      if (direct && !el.querySelector("ul")) {
        const abs = absoluteUrl(url, direct.getAttribute("href"));
        if (!seen.has(abs)) {
          seen.add(abs);
          out.push({ url: abs, title: heading });
        }
      }
      return;
    }
    el.querySelectorAll("a[href]").forEach((a) => {
      const abs = absoluteUrl(url, a.getAttribute("href"));
      if (seen.has(abs)) return;
      if (!/\/(20\d{2}\/\d{2}\/\d{2}\/|chapter|bmhs|bhms)/i.test(abs)) return;
      seen.add(abs);
      const part = (a.textContent || "").replace(/\s+/g, " ").trim();
      out.push({ url: abs, title: heading ? `${heading} (${part})` : part });
    });
  });
  return out;
}
