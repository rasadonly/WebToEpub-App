// Masseffect2 (uCoz): no central TOC — walk the prev/next graph from the
// pasted chapter (BFS, both directions from every page found, visited-set,
// cap 1000 pages). The links are NOT self-consistent: 5296's next points
// back to 5294 (2-cycle) and its prev leaves the story, and the last
// chapter (5314, "30.5") is the target of NO next link — it is only found
// when the user pastes it (or a later chapter). Every step is validated
// (same /publ/<section>-<id> prefix AND articleBody present). ORDER BY
// THE CHAPTER NUMBER in <title> ("Второй шанс. 30.N"), never by walk order.
//
// 2 Jan 2027: https://www.masseffect2.in answers a chapter in ~1 s, but
// plain http:// hangs past 20 s and a 503 page made the old sequential
// walk churn the unbounded getText route ladder (3 sweeps x every proxy)
// per page — the "chapter 503 hang / slow TOC". Canonicalise to
// https://www, fetch each page bounded, walk the frontier 4-wide, and
// fail incomplete when a linked chapter cannot be fetched instead of
// silently shipping a book with chapters missing. A fetched stub page
// (no articleBody) is still just not a chapter.
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { incompleteError, smartGetText } from "../fetch/http.js";

const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);

export function masseffect2Origin(url) {
  const u = new URL(url);
  return /(^|\.)masseffect2\.in$/i.test(u.hostname) ? "https://www.masseffect2.in" : u.origin;
}

export async function tocMasseffect2(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/publ\/((?:\d+-){2}\d+)-(\d+)$/);
  if (!m) throw new Error("Masseffect2: no /publ/ chapter id in URL");
  const origin = masseffect2Origin(url);
  const section = `/publ/${m[1]}`;
  const startUrl = `${origin}${u.pathname}`;
  const readPage = async (pageUrl) => {
    const html = await smartGetText(pageUrl, 8000, 20000);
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
      if (t === "Предыдущая глава") prev = `${origin}${p}`;
      else next = `${origin}${p}`;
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
  const visited = new Set([startUrl]);
  // BFS over the prev/next graph: the links are not self-consistent (a
  // 2-cycle, a prev that leaves the story, a last chapter no next link
  // points to), so a backward-then-forward walk misses chapters that are
  // only reachable via a prev link found during the forward phase (and
  // vice versa). BFS from the pasted URL follows both directions from
  // every page found and reaches the whole connected component. The
  // frontier is fetched 4-wide; order is by chapter number regardless.
  let frontier = [startUrl];
  while (frontier.length && pages.size < 1000) {
    const batch = frontier.splice(0, 4);
    const results = await Promise.all(batch.map(async (pageUrl) => {
      try {
        return { page: await readPage(pageUrl) };
      } catch (e) {
        return { error: e, pageUrl };
      }
    }));
    for (const { page, error, pageUrl } of results) {
      if (error) {
        if (!pages.size && pageUrl === startUrl) throw error;
        throw incompleteError(`chapter list: ${pageUrl} could not be loaded`, error);
      }
      if (!page) continue;
      pages.set(page.url, page);
      for (const nxt of [page.prev, page.next]) {
        if (nxt && !visited.has(nxt)) {
          visited.add(nxt);
          frontier.push(nxt);
        }
      }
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

export async function bodyMasseffect2(chapterUrl) {
  const u = new URL(chapterUrl);
  const url = `${masseffect2Origin(chapterUrl)}${u.pathname}`;
  const html = extractWithSelector(
    parseHtml(await smartGetText(url, 8000, 25000)),
    "div[itemprop=articleBody]"
  );
  if (textLen(html) < 20) throw new Error("Masseffect2: chapter text not found");
  return html;
}
