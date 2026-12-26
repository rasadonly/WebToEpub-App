// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// --- NovelPhoenix (novelphoenix.com) ---
// Chapter list is paginated at /novel/<slug>/chapters?page=N, 100 per page
// (verified live 2026-12-05: Shadow Slave page 1 = ch 1–100). Direct fetch
// 403s from datacenter IPs, so smartGetText (proxy routes) is used here.
// Chapter pages carry the prose in div#content (10,471 chars for ch 1).
export async function tocNovelphoenix(url) {
  const m = String(url).match(/novelphoenix\.com\/novel\/([a-z0-9][a-z0-9\-]*)/i);
  if (!m) throw new Error("NovelPhoenix: no novel slug in URL");
  const slug = m[1];
  const base = `https://novelphoenix.com/novel/${slug}`;
  const byNum = new Map();
  for (let page = 1; page <= 200; page++) {
    const html = await smartGetText(`${base}/chapters?page=${page}`, 15000, 45000);
    const doc = parseHtml(html);
    const links = [...doc.querySelectorAll("ul.chapter-list li a[href]")];
    if (!links.length) break;
    for (const a of links) {
      let raw = unwrapProxyUrl(a.getAttribute("href") || "");
      if (raw.startsWith("/")) raw = "https://novelphoenix.com" + raw;
      const cm = raw.match(/\/chapter-(\d+)/);
      if (!cm) continue;
      const num = Number(cm[1]);
      if (!byNum.has(num)) {
        const strong = a.querySelector("strong.chapter-title");
        const title =
          (strong ? strong.textContent.trim() : "") ||
          (a.textContent || "").replace(/\s+/g, " ").trim() ||
          `Chapter ${num}`;
        byNum.set(num, { url: raw, title });
      }
    }
    if (links.length < 100) break;
  }
  if (!byNum.size) throw new Error("NovelPhoenix: no chapters found");
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, e]) => e);
}
