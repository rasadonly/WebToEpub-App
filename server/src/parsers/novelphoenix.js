// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// --- NovelPhoenix (novelphoenix.com) ---
// Chapter list is paginated at /novel/<slug>/chapters?page=N, 100 per page,
// and every page names all the others in its range picker. Fast callers are
// blocked for ~10 s, so requests go through the site's shared allowance
// (fetch/paced.js). Chapter pages carry the prose in div#content.
export async function tocNovelphoenix(url) {
  const m = String(url).match(/novelphoenix\.com\/novel\/([a-z0-9][a-z0-9\-]*)/i);
  if (!m) throw new Error("NovelPhoenix: no novel slug in URL");
  const slug = m[1];
  const base = `https://novelphoenix.com/novel/${slug}`;
  const byNum = new Map();
  let lastPage = 1;
  const readPage = async (page) => {
    const html = await smartGetText(`${base}/chapters?page=${page}`, 15000, 120000, { urgent: true });
    const doc = parseHtml(html);
    for (const el of doc.querySelectorAll("option[value], a[href]")) {
      const target = unwrapProxyUrl(el.getAttribute("value") || el.getAttribute("href") || "");
      const pm = target.match(/\/novel\/([^/?#]+)\/chapters\?page=(\d+)/);
      if (pm && pm[1] === slug) lastPage = Math.max(lastPage, Math.min(200, Number(pm[2])));
    }
    return [...doc.querySelectorAll("ul.chapter-list li a[href]")];
  };
  const add = (links) => {
    for (const a of links) {
      let raw = unwrapProxyUrl(a.getAttribute("href") || "");
      if (raw.startsWith("/")) raw = "https://novelphoenix.com" + raw;
      const cm = raw.match(/\/chapter-(\d+)/);
      if (!cm) continue;
      const num = Number(cm[1]);
      if (byNum.has(num)) continue;
      const strong = a.querySelector("strong.chapter-title");
      const title =
        (strong ? strong.textContent.trim() : "") ||
        (a.textContent || "").replace(/\s+/g, " ").trim() ||
        `Chapter ${num}`;
      byNum.set(num, { url: raw, title });
    }
  };

  let links = await readPage(1);
  add(links);
  if (lastPage > 1) {
    const named = lastPage;
    const pages = await Promise.all(Array.from({ length: named - 1 }, (_, i) => readPage(i + 2)));
    pages.forEach((found, i) => {
      if (!found.length) throw new Error(`NovelPhoenix: chapter list page ${i + 2} came back empty`);
      add(found);
    });
    links = pages[pages.length - 1];
    lastPage = named;
  }
  // A full last page may have a newer one behind it.
  for (let page = lastPage + 1; links.length >= 100 && page <= 200; page++) {
    links = await readPage(page);
    add(links);
  }
  if (!byNum.size) throw new Error("NovelPhoenix: no chapters found");
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, e]) => e);
}
