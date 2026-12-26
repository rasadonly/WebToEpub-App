// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { bodyGeneric } from "../fetch/generic.js";
import { parseHtml } from "../fetch/html.js";
import { getJson, getText, retryTocPage } from "../fetch/http.js";
import { firecrawlFetchHtml } from "../firecrawlSession.js";

// --- UUKanshu: CN raw fiction ---

// --- Shanghai Fantasy: chapter list comes from a WordPress JSON API keyed by data-cat ---
export async function tocAlicesw(url) {
  // alicesw.com rebuilt as Next.js (deployed 3 Dec 2026): the book page no
  // longer renders .mulu_list, /other/chapters/id/<id>.html 404s, and book
  // URLs moved from /novel/<id> to /books/<id> — so the old parser threw
  // "book id not found" on every book and the generic fallback returned a
  // partial, scrambled list (it silently dropped ch 1–2: the AI filter's
  // prev/next subtraction cannot restore /read/<id> links, which carry no
  // book id in the URL). The chapter list is embedded in the book page as
  // JSON: "initialChapters" (first 10) plus a "chapters" window (latest
  // 10), each entry with its /read/<id>, chapter_index and display_title.
  // A long book's middle is recovered by walking the "下一章" links from
  // the end of the first window to the start of the latest window.
  const readUrl = (id) => `https://www.alicesw.com/read/${id}`;
  const chapterObjs = (clean) => {
    const re = /"id":(\d+),"chapter_no":\d+,"book_id":\d+,"title":"((?:[^"\\]|\\.)*)","chapter_index":(\d+),"display_number":(\d+),"display_title":"((?:[^"\\]|\\.)*)"/g;
    return [...clean.matchAll(re)].map((m) => ({
      url: readUrl(m[1]),
      title: m[5].replace(/\\"/g, '"'),
      idx: Number(m[3]),
    }));
  };
  const pageTitle = (clean) => {
    const m = clean.match(/"display_title":"((?:[^"\\]|\\.)*)"/);
    return m ? m[1].replace(/\\"/g, '"') : "";
  };
  const nextLink = (doc) =>
    [...doc.querySelectorAll("a[href]")].find(
      (a) => (a.getAttribute("href") || "").startsWith("/read/") && a.textContent.trim() === "下一章"
    );

  let pageUrl = url;
  let html = await getText(pageUrl);
  let doc = parseHtml(html);
  if (/\/read\/\d+/.test(pageUrl)) {
    const bl = [...doc.querySelectorAll("a[href]")].find((a) => /^\/books\/\d+/.test(a.getAttribute("href") || ""));
    if (bl) {
      pageUrl = new URL(bl.getAttribute("href"), "https://www.alicesw.com/").href;
      html = await getText(pageUrl);
      doc = parseHtml(html);
    }
  }
  const bookTitle = (doc.querySelector("h1")?.textContent || "").trim();
  const clean = html.replace(/\\"/g, '"');
  // 22 Dec 2026: chapter pages dropped their 下一章 anchors, so the
  // gap-walk below silently returned only the 20 embedded chapters
  // (forum report 21 Dec: "only went to 20"). The site's own chapters
  // API returns the full list in one call — use it first.
  const bookId = clean.match(/"book_id":(\d+)/)?.[1];
  if (bookId) {
    // null after a second failure: fall through to embedded windows + walk.
    const api = await retryTocPage(() => getJson(`https://www.alicesw.com/api/v1/books/${bookId}/chapters`), 0);
    const rows = Array.isArray(api?.data) ? api.data : [];
    const list = rows
      .filter((c) => c && c.chapter_no && c.is_free !== false)
      .map((c) => ({ url: readUrl(c.chapter_no), title: c.display_title || c.title || `Chapter ${c.display_number || ""}`.trim() }));
    if (list.length) return list;
  }
  let out = chapterObjs(clean);
  // The JSON windows miss unnumbered extras (e.g. a 后记 epilogue, which
  // is rendered as a chapter row but is not a chapter object), so merge in
  // any /read/ row the JSON did not cover, in page order.
  const cleanAnchorTitle = (a) => {
    const span = a.querySelector('[class*="ChapterList_title"]');
    const t = (span ? span.textContent : a.textContent).trim();
    return t.replace(/\s*\d[\d,]*\s*字\s*·.*$/, "").trim();
  };
  const seen = new Map(out.map((c) => [c.url, c]));
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    if (!href.startsWith("/read/")) continue;
    const title = cleanAnchorTitle(a);
    if (!title || title === "开始阅读") continue;
    const abs = new URL(href, "https://www.alicesw.com/").href;
    if (!seen.has(abs)) seen.set(abs, { url: abs, title, idx: NaN });
  }
  out = [...seen.values()];
  out.sort((a, b) => (a.idx - b.idx) || 0);
  // Fill index gaps by walking 下一章. Only long books have gaps (a short
  // book's JSON windows are contiguous), so small books cost one fetch.
  for (let g = 0; g < out.length - 1; g++) {
    const a = out[g], b = out[g + 1];
    if (!Number.isFinite(a.idx) || !Number.isFinite(b.idx) || b.idx - a.idx <= 1) continue;
    const target = b.url;
    const middle = [];
    const seenWalk = new Set(out.map((c) => c.url));
    let curHtml = await retryTocPage(() => getText(a.url), out.length);
    let reached = false;
    for (let step = 0; step < 2000; step++) {
      const nx = nextLink(parseHtml(curHtml));
      if (!nx) break;
      const nu = new URL(nx.getAttribute("href"), "https://www.alicesw.com/").href;
      if (nu === target) { reached = true; break; }
      if (seenWalk.has(nu)) break;
      const nhtml = await retryTocPage(() => getText(nu), out.length);
      const nclean = nhtml.replace(/\\"/g, '"');
      if (bookTitle && !nclean.includes(bookTitle)) break;
      middle.push({ url: nu, title: pageTitle(nclean) || "下一章", idx: NaN });
      seenWalk.add(nu);
      curHtml = nhtml;
    }
    if (!reached) throw new Error("Incomplete chapter list: the middle chapters could not be loaded — please try again");
    if (middle.length) out.splice(g + 1, 0, ...middle);
  }
  if (!out.length) throw new Error("AliceSW: no chapters found on book page");
  return out.map(({ url, title }) => ({ url, title }));
}

export async function bodyAlicesw(url) {
  // Chapter text loads via /api/v1/chapters/<id> behind a browser
  // reader ticket (22 Dec 2026); the HTML page is a loading shell.
  // Fetch the API inside the Firecrawl browser session, whose cookies
  // carry the ticket.
  const id = url.match(/\/read\/(\d+)/)?.[1];
  if (!id) return bodyGeneric(url, ".read-content, .j_readContent");
  const apiUrl = `https://www.alicesw.com/api/v1/chapters/${id}`;
  let raw = "";
  try {
    raw = await firecrawlFetchHtml(apiUrl);
  } catch (e) {
    if (e?.code === "FIRECRAWL_CAP") throw e;
    raw = "";
  }
  if (raw) {
    try {
      const j = JSON.parse(raw);
      const d = j?.data || j;
      const content = d?.content || d?.body || d?.text || "";
      if (content && content.replace(/<[^>]+>/g, "").trim().length > 20) {
        return /<p[\s>]/i.test(content)
          ? content
          : content.split(/\n{2,}|\r\n\r\n/).map((t) => `<p>${t.trim()}</p>`).join("");
      }
    } catch { /* not JSON: fall through */ }
    if (raw.replace(/<[^>]+>/g, "").trim().length > 500 && !/READER_TICKET/.test(raw)) return raw;
  }
  const e = new Error("AliceSW chapter text requires a browser reader ticket");
  e.blocked = true;
  throw e;
}
