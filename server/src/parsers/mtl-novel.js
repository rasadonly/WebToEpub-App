// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// mtl-novel.com 403s / drops the connection on slash-less novel and
// chapter URLs (verified 2 Jan 2027: ".../novel/<slug>" = 403, the same
// URL with a trailing slash = 200). A pasted/shared link often loses the
// slash, and the TOC fallback ladder then churns past the reader's idle
// budget instead of answering. Normalize every mtl-novel URL to the
// slash form the site actually serves; a chapter link pasted as the book
// link resolves to its novel page for the TOC/meta.
export function normalizeMtlNovelUrl(url, { novelPage = false } = {}) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const m = u.pathname.match(/^\/novel\/([^/]+)(?:\/([^/]+))?\/?$/);
  if (!m) return url;
  u.search = "";
  u.hash = "";
  u.pathname = novelPage || !m[2] ? `/novel/${m[1]}/` : `/novel/${m[1]}/${m[2]}/`;
  return u.href;
}

export async function tocMtlNovel(url) {
  // Dedicated (not a siteConfigs entry) on purpose: the generic staged path
  // runs its AI chapter filter over this site's list and drops real chapters
  // (verified: 168 on the page, 165 out of the generic path, chapter 1 gone).
  const pageUrl = normalizeMtlNovelUrl(url, { novelPage: true });
  const doc = parseHtml(await getText(pageUrl));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll(".ch-list a.ch-link").forEach((a) => {
    const abs = normalizeMtlNovelUrl(absoluteUrl(pageUrl, a.getAttribute("href")));
    if (seen.has(abs)) return;
    seen.add(abs);
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    out.push({ url: abs, title });
  });
  return out;
}

export async function bodyMtlNovel(chapterUrl) {
  const doc = parseHtml(await getText(normalizeMtlNovelUrl(chapterUrl)));
  // The prose lives in #chapter-par; the generic densest-block path also
  // shipped the settings button and empty ad widgets around it.
  const par = doc.querySelector("#chapter-par") || doc.querySelector(".par");
  return par ? par.innerHTML : "";
}

export async function metaMtlNovel(url) {
  const pageUrl = normalizeMtlNovelUrl(url, { novelPage: true });
  const doc = parseHtml(await getText(pageUrl));
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
  const title = clean(doc.querySelector("h1.entry-title")?.textContent);
  if (!title) return null;
  let author = "";
  doc.querySelectorAll("table.info tr").forEach((tr) => {
    const cells = tr.querySelectorAll("td");
    if (cells.length >= 2 && clean(cells[0].textContent).toLowerCase() === "author") {
      author = clean(cells[1].textContent);
    }
  });
  const img = doc.querySelector("img.main-tmb");
  const cover = absoluteUrl(
    pageUrl,
    img?.getAttribute("data-src") || img?.getAttribute("src") || ""
  );
  const description = clean(doc.querySelector(".desc")?.textContent)
    .replace(/^Novel Summary\s*/i, "")
    .slice(0, 600);
  return { title, author, cover: /^https?:/i.test(cover) ? cover : "", description };
}
