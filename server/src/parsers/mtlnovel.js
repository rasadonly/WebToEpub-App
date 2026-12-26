// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

export async function tocMtlnovel(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const slug = parts[1];
  if (!slug) throw new Error("No MTLNovel.me slug in URL");
  const doc = parseHtml(await getText(`https://mtlnovel.me/ajax/chapters/?slug=${encodeURIComponent(slug)}`));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href") || "";
    if (!href.startsWith("/read/")) return;
    const abs = absoluteUrl(url, href);
    if (seen.has(abs)) return;
    seen.add(abs);
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    out.push({ url: abs, title });
  });
  return out;
}
