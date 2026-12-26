// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

export async function tocMtlNovel(url) {
  // Dedicated (not a siteConfigs entry) on purpose: the generic staged path
  // runs its AI chapter filter over this site's list and drops real chapters
  // (verified: 168 on the page, 165 out of the generic path, chapter 1 gone).
  const doc = parseHtml(await getText(url));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll(".ch-list a.ch-link").forEach((a) => {
    const abs = absoluteUrl(url, a.getAttribute("href"));
    if (seen.has(abs)) return;
    seen.add(abs);
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    out.push({ url: abs, title });
  });
  return out;
}
