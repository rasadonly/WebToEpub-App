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
  const isPart = (abs) => /\/(20\d{2}\/\d{2}\/\d{2}\/|chapter|bmhs|bhms)/i.test(abs);
  const squash = (el) => (el.textContent || "").replace(/\s+/g, " ").trim();
  root.querySelectorAll("p, li, h1, h2, h3, h4").forEach((el) => {
    const text = squash(el);
    if (/^Chapter\s+\d+\b/.test(text)) {
      // Nested part lists are walked by their own <li>, not named here.
      const own = el.cloneNode(true);
      own.querySelectorAll("ul, ol").forEach((list) => list.remove());
      heading = squash(own);
      const links = [...own.querySelectorAll("a[href]")]
        .map((a) => ({ abs: absoluteUrl(url, a.getAttribute("href")), part: squash(a) }))
        .filter((link, i) => i === 0 || isPart(link.abs));
      const several = new Set(links.map((link) => link.abs)).size > 1;
      // Several parts beside the heading: name them like parts below it.
      if (several) {
        own.querySelectorAll("a[href]").forEach((a) => { if (!/^Chapter\s+\d+\b/.test(squash(a))) a.remove(); });
        heading = squash(own);
      }
      links.forEach(({ abs, part }) => {
        if (seen.has(abs)) return;
        seen.add(abs);
        out.push({ url: abs, title: several && !/^Chapter\s+\d+\b/.test(part) ? `${heading} (${part})` : heading });
      });
      return;
    }
    el.querySelectorAll("a[href]").forEach((a) => {
      const abs = absoluteUrl(url, a.getAttribute("href"));
      if (seen.has(abs)) return;
      if (!isPart(abs)) return;
      seen.add(abs);
      const part = squash(a);
      out.push({ url: abs, title: heading ? `${heading} (${part})` : part });
    });
  });
  return out;
}
