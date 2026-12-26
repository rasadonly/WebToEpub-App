// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// ---- Google Sites (sites.google.com/view/<site>/<novel>) -------------------
// A Google Sites novel site: the novel page is /view/<site>/<novel-slug> and
// its chapters are /view/<site>/<novel-slug>/<chapter-slug> (e.g. aum-1).
// Google hosts it (server ESF), so there is no Cloudflare wall and no login;
// the pages are plain server-rendered HTML. Chapter prose lives in
// <p class="zfr3Q CDt4Ke"> elements (69 paragraphs, ~14k chars on ch. 1).
// The sidebar lists every novel on the site, so the TOC must filter to links
// under this novel's own path only.

export function googleSitesNovelPath(tocUrl) {
  try {
    const u = new URL(tocUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    // /view/<site>/<novel-slug>[/...]
    if (parts.length >= 3 && parts[0] === "view") {
      return { origin: u.origin, site: parts[1], novel: parts[2] };
    }
  } catch {
    /* ignore */
  }
  return null;
}

export async function tocGoogleSites(tocUrl) {
  const np = googleSitesNovelPath(tocUrl);
  if (!np)
    throw new Error("GoogleSites: could not read the novel path from the URL");
  const base = `${np.origin}/view/${np.site}/${np.novel}`;
  const prefix = `/view/${np.site}/${np.novel}/`;
  const doc = parseHtml(await smartGetText(base, 15000, 45000));
  const byNumber = new Map();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    const abs = absoluteUrl(np.origin, href);
    let path = "";
    try {
      path = new URL(abs).pathname;
    } catch {
      continue;
    }
    if (!path.startsWith(prefix)) continue;
    const slug = path.slice(prefix.length).split("/")[0];
    if (!slug) continue;
    const m = slug.match(/(\d+)$/);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (byNumber.has(n)) continue;
    byNumber.set(n, {
      url: abs,
      title: (a.textContent || "").trim() || `Chapter ${n}`,
      _num: n,
    });
  }
  const out = [...byNumber.values()].sort((a, b) => a._num - b._num);
  if (!out.length)
    throw new Error("GoogleSites: no chapters found for this novel");
  return out;
}

export async function bodyGoogleSites(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 15000, 45000));
  const texts = [];
  for (const p of doc.querySelectorAll("p.zfr3Q.CDt4Ke")) {
    const t = (p.textContent || "").replace(/[ ‌‍﻿]/g, "").trim();
    if (t) texts.push(t);
  }
  if (!texts.length)
    throw new Error("GoogleSites: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

/** Novel meta for Google Sites. The page <title> is "<site-name> - <novel-title>"
 * (e.g. "loveeattea - An Unbreakable Marriage"), and the site name is not a
 * known brand, so cleanBookTitle would leave it in. Take the part after the
 * last " - " as the novel title. */
export async function googleSitesMeta(tocUrl) {
  const html = await smartGetText(tocUrl, 15000, 45000);
  const ogTitle = (html.match(/property="og:title" content="([^"]*)"/) || [])[1] || "";
  const titleTag = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
  const raw = (ogTitle || titleTag).replace(/\s+/g, " ").trim();
  if (!raw) return null;
  const parts = raw.split(" - ").map((s) => s.trim()).filter(Boolean);
  const title = parts.length > 1 ? parts[parts.length - 1] : raw;
  const cover = (html.match(/property="og:image" content="([^"]*)"/) || [])[1] || "";
  const description = (html.match(/property="og:description" content="([^"]*)"/) || [])[1] || "";
  return {
    title,
    author: "",
    cover,
    description: description.replace(/&amp;/g, "&").replace(/&quot;/g, '"').trim(),
  };
}
