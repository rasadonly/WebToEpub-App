// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml, stripInside } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// ---------------- kanunu8.com (努努书坊) ----------------

// ---------------- tianyabooks.com (天涯书库) ----------------

export async function tocTianya(url) {
  const doc = parseHtml(await getText(url));
  const out = [];
  doc.querySelectorAll(".idx-list a, .mulu-list a").forEach((a) => {
    const href = a.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    out.push({ url: absoluteUrl(url, href), title: (a.textContent || "").trim() });
  });
  return out;
}

export async function bodyTianya(url) {
  const doc = parseHtml(await getText(url));
  const container = doc.querySelector(".article") || doc.querySelector(".container");
  if (!container) return "";
  stripInside(container, "script, style, iframe, ins, .meta, .breadcrumb, .chapter-links, .ad-bottom");
  return container.innerHTML;
}
