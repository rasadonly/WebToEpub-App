// Shared helpers for per-site parser modules (Step 8, 26 Dec 2026).
//
// Late-binding dispatch: bodyNoveli recurses into the fetcher dispatch
// (fetchChapterContent) for source_url chapters. Parser modules must never
// import fetcher.js (cycle), so fetcher.js registers its dispatch here at
// load and noveli.js calls this same-named wrapper. Behavior identical to
// the pre-split direct call.
import { parseHtml, absoluteUrl, unwrapProxyUrl } from "../fetch/html.js";
let dispatchFetchChapterContent = null;
export function setFetchChapterContent(fn) {
  dispatchFetchChapterContent = fn;
}
export function fetchChapterContent(...args) {
  if (!dispatchFetchChapterContent)
    throw new Error("fetchChapterContent dispatch not registered");
  return dispatchFetchChapterContent(...args);
}

// Moved from fetcher.js (Step 8d): shared by 26 toc parsers.

export function regexLinks(html, base, hrefRe) {
  const out = [];
  for (const m of html.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/g)) {
    const rawHref = m[1].replace(/&amp;/g, '&').replace(/&#038;/g, '&').replace(/&quot;/g, '"');
    const url = absoluteUrl(base, unwrapProxyUrl(rawHref));
    if (!hrefRe.test(url)) continue;
    const title = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    out.push({ url, title });
  }
  return out;
}

// Moved from fetcher.js (Step 8i): shared by wntl + novelnow body parsers.
export function markdownToHtml(md) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const blocks = String(md || "")
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  return blocks
    .map((b) => {
      if (/^#{1,3}\s/.test(b)) return `<h3>${esc(b.replace(/^#{1,3}\s*/, ""))}</h3>`;
      return `<p>${esc(b).replace(/\n/g, "<br/>")}</p>`;
    })
    .join("\n");
}
