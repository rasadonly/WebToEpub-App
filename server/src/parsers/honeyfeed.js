// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- Novelight (novelight.net) ---
export async function tocHoneyfeed(url) {
  const m = new URL(url).pathname.match(/\/novels\/(\d+)/);
  if (!m) throw new Error("No Honeyfeed novel id in URL");
  const id = m[1];
  const base = "https://www.honeyfeed.fm";
  const doc = parseHtml(await getText(`${base}/novels/${id}/chapters`));
  const byId = new Map();
  doc.querySelectorAll("a[href]").forEach((a) => {
    // Heroku egress may serve this page via the Lovable proxy, which
    // percent-encodes every link (e.g. %2Fchapters%2F123); decode first
    // so the chapter pattern matches both direct and proxied pages.
    let href = a.getAttribute("href") || "";
    try { href = decodeURIComponent(href); } catch { /* keep raw href */ }
    const mm = href.match(/\/chapters\/(\d+)/);
    if (!mm) return;
    const num = Number(mm[1]);
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!byId.has(num)) byId.set(num, { url: `${base}/chapters/${num}`, title });
  });
  // Numeric ids increase chronologically, so ascending order is the book order.
  return [...byId.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([num, entry], i) => ({ url: entry.url, title: entry.title || `Chapter ${i + 1}` }));
}
