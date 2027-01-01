// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText, tocPaginated } from "../fetch/http.js";

// --- NovelPhoenix (novelphoenix.com) ---
// Chapter list is paginated at /novel/<slug>/chapters?page=N, 100 per page,
// and every page names all the others in its range picker. Fast callers are
// blocked for ~10 s, so requests go through the site's shared allowance
// (fetch/paced.js). Chapter pages carry the prose in div#content.
export async function tocNovelphoenix(url, ctx = null) {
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

  const collect = (links) => {
    const before = byNum.size; add(links);
    return { items: [...byNum.values()].slice(before), rawCount: links.length };
  };
  const first = collect(await readPage(1));
  if (!byNum.size) throw new Error("NovelPhoenix: no chapters found");
  // Paced host: tocPaginated caps to 1 lane; the shared allowance in
  // paced.js still governs every request.
  let lastRaw = first.rawCount;
  const collectTracked = (links) => { const r = collect(links); lastRaw = r.rawCount; return r; };
  if (lastPage > 1) {
    await tocPaginated({
      ctx, host: "novelphoenix.com", firstItems: first.items, totalPages: lastPage,
      loadPage: readPage, collect: collectTracked,
    });
  }
  // A full last page may have a newer one behind it.
  if (lastRaw >= 100) {
    await tocPaginated({
      ctx, host: "novelphoenix.com", firstItems: [], firstPage: Math.max(1, lastPage),
      maxPages: 200, pageSize: 100, loadPage: readPage, collect: collectTracked,
    });
  }
  if (!byNum.size) throw new Error("NovelPhoenix: no chapters found");
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, e]) => e);
}
