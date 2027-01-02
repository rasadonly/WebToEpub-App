// xtruyen.vn (added 2 Jan 2027): Vietnamese free novels behind a hard
// Cloudflare managed challenge on every datacenter route (direct, peer
// and proxies all 403 "Just a moment"); Firecrawl session egress passes
// cleanly. Chapters are free/no-login (verified ch.1 + ch.95 full prose
// anonymous). The generic heuristic TOC mis-ordered this site (finale
// shipped as chapter 2 via the "Chương cuối" shortcut button), so the
// dedicated parser reads only the chapter-list groups and sorts by the
// chuong-N number. Groups lazy-load 100 at a time: a group that is not
// loaded in the fetched page means the list would be short, so fail
// incomplete instead of shipping a stub book.
import { parseHtml } from "../fetch/html.js";
import { getText, incompleteError } from "../fetch/http.js";
import { firecrawlFetchHtml } from "../firecrawlSession.js";

const chapterNo = (url) => {
  const m = String(url || "").match(/\/chuong-(\d+)\/?(?:[?#]|$)/i);
  return m ? Number(m[1]) : NaN;
};

export function parseXtruyenToc(html, baseUrl) {
  const doc = parseHtml(html || "");
  const section = doc.querySelector("#chapterListSection");
  if (!section) return [];
  // Completeness: every lazy-load group must be loaded, and the loaded
  // links must cover the highest chapter number the summaries claim.
  let claimedMax = 0;
  for (const group of section.querySelectorAll(".xt-chap-group")) {
    const range = (group.querySelector("summary")?.textContent || "").match(/(\d+)\s*-\s*(\d+)/);
    if (range) claimedMax = Math.max(claimedMax, Number(range[2]));
    if (group.getAttribute("data-loaded") !== "1") {
      throw incompleteError("XTruyen chapter list: a chapter group was not loaded — please try again");
    }
  }
  const byNo = new Map();
  for (const a of section.querySelectorAll(".xt-chap-ul a[href]")) {
    const url = new URL(a.getAttribute("href"), baseUrl).href;
    const no = chapterNo(url);
    if (!Number.isFinite(no) || byNo.has(no)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim() || `Chương ${no}`;
    byNo.set(no, { url, title });
  }
  const list = [...byNo.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  if (claimedMax && list.length < claimedMax) {
    throw incompleteError(`XTruyen chapter list: only ${list.length} of ${claimedMax} chapters loaded — please try again`);
  }
  return list;
}

export async function tocXtruyen(url) {
  // Chapter URL pasted: the book page is its parent path.
  const bookUrl = url.replace(/\/chuong-\d+\/?(?:[?#].*)?$/i, "/");
  let html = "";
  try {
    html = await getText(bookUrl);
  } catch (e) {
    if (!e?.blocked) throw e;
  }
  let list = html ? parseXtruyenToc(html, bookUrl) : [];
  if (!list.length) {
    // Datacenter routes are CF-walled; the session route is the way in.
    html = await firecrawlFetchHtml(bookUrl);
    list = parseXtruyenToc(html, bookUrl);
  }
  if (!list.length) throw new Error("XTruyen: no chapters found on book page");
  return list;
}
