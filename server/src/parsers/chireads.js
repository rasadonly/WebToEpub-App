// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// --- ChiReads (chireads.com, French) ---
// Novel page: /category/translatedtales/<slug>/ (or /category/original/).
// Volumes are div.chapitre blocks, each with a div.title and <a> chapter
// links; chapter URLs are /translatedtales/<slug>/chapitre-N-.../<date>/.
// Verified live 2026-12-06: "Nécromancien !" = 639 chapter links
// (ch 1–634), ch 1 div#content = 6,769 chars of French prose.
export async function tocChireads(url) {
  let pageUrl = String(url);
  const chapMatch = pageUrl.match(/chireads\.com\/(translatedtales|original)\/([a-z0-9][a-z0-9\-]*)\/chapitre-/i);
  if (chapMatch) {
    pageUrl = `https://chireads.com/category/${chapMatch[1]}/${chapMatch[2]}/`;
  }
  const html = await smartGetText(pageUrl, 15000, 45000);
  const doc = parseHtml(html);
  // Volume blocks hold most chapters, but a few links (e.g. the latest
  // chapters at the top of the page) sit outside div.chapitre — collect
  // both sets and dedupe by chapter number.
  const anchors = [
    ...doc.querySelectorAll("div.chapitre a[href]"),
    ...doc.querySelectorAll("a[href*=\"chapitre-\"]"),
  ];
  const byNum = new Map();
  for (const a of anchors) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (raw.startsWith("/")) raw = "https://chireads.com" + raw;
    const cm = raw.match(/\/chapitre-(\d+)(?:[-/]|$)/);
    if (!cm) continue;
    const num = Number(cm[1]);
    if (!byNum.has(num)) {
      const text = (a.textContent || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
      // The "Commencer la Lecture" start-reading link points at ch 1
      // but carries no chapter title — fall back to Chapitre N.
      const title = /chapitre/i.test(text) ? text : `Chapitre ${num}`;
      byNum.set(num, { url: raw, title });
    }
  }
  if (!byNum.size) throw new Error("ChiReads: no chapters found");
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, e]) => e);
}
