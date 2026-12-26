// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// Masseffect2 (uCoz): no central TOC — walk the prev/next graph from the
// pasted chapter (BFS, both directions from every page found, visited-set,
// cap 1000 pages). The links are NOT self-consistent: 5296's next points
// back to 5294 (2-cycle) and its prev leaves the story, and the last
// chapter (5314, "30.5") is the target of NO next link — it is only found
// when the user pastes it (or a later chapter). Every step is validated
// (same /publ/<section>-<id> prefix AND articleBody present). ORDER BY
// THE CHAPTER NUMBER in <title> ("Второй шанс. 30.N"), never by walk order.
export async function tocMasseffect2(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/publ\/((?:\d+-){2}\d+)-(\d+)$/);
  if (!m) throw new Error("Masseffect2: no /publ/ chapter id in URL");
  const section = `/publ/${m[1]}`;
  const startUrl = `${u.origin}${u.pathname}`;
  const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);
  const readPage = async (pageUrl) => {
    let html = "";
    try {
      html = await getText(pageUrl);
    } catch {
      return null;
    }
    const doc = parseHtml(html);
    const body = doc.querySelector("div[itemprop=articleBody]");
    if (!body || textLen(body.innerHTML) < 100) return null;
    const title = (doc.querySelector("title")?.textContent || "").trim();
    const numMatch = title.match(/(\d+(?:\.\d+)?)\s*$/);
    let prev = null;
    let next = null;
    doc.querySelectorAll("a[href]").forEach((a) => {
      const t = (a.textContent || "").trim();
      if (t !== "Предыдущая глава" && t !== "Следующая глава") return;
      const href = absoluteUrl(pageUrl, a.getAttribute("href") || "");
      let p;
      try {
        p = new URL(href).pathname;
      } catch {
        return;
      }
      if (!p.startsWith(section + "-")) return;
      if (t === "Предыдущая глава") prev = `${u.origin}${p}`;
      else next = `${u.origin}${p}`;
    });
    return {
      url: pageUrl,
      title: title || pageUrl,
      num: numMatch ? Number(numMatch[1]) : null,
      prev,
      next,
    };
  };
  const pages = new Map();
  const visited = new Set();
  // BFS over the prev/next graph: the links are not self-consistent (a
  // 2-cycle, a prev that leaves the story, a last chapter no next link
  // points to), so a backward-then-forward walk misses chapters that are
  // only reachable via a prev link found during the forward phase (and
  // vice versa). BFS from the pasted URL follows both directions from
  // every page found and reaches the whole connected component.
  const queue = [startUrl];
  while (queue.length && pages.size < 1000) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    const page = await readPage(cur);
    if (!page) continue;
    pages.set(page.url, page);
    for (const nxt of [page.prev, page.next]) {
      if (nxt && !visited.has(nxt) && !queue.includes(nxt)) queue.push(nxt);
    }
  }
  const out = [...pages.values()];
  out.sort((a, b) => {
    if (a.num != null && b.num != null) return a.num - b.num;
    if (a.num != null) return -1;
    if (b.num != null) return 1;
    return 0;
  });
  if (!out.length) throw new Error("Masseffect2: no chapters found");
  return out.map(({ url, title }) => ({ url, title }));
}
