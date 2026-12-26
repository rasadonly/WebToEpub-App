// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml, sanitizeHtml, stripInside } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// ---- Snowy Translations (snowytranslations.com) ----
// WordPress site. Each series page carries its own chapter index, but the
// wrapper differs by the series' age: a .gp-auto-toc list (newer series),
// a ul.gp-chapter-toc-list, or plain dated-post links inside .entry-content
// (older series). None of them match the generic parser's chapter-link
// scoring, which instead returned the sidebar's two most recent posts.
// Later chapters are listed with the teaser label "Read advanced chapters"
// (the posts themselves hold the full chapter), so those entries are
// numbered by their position in the list. Chapter posts embed the same
// dropdown, prev/next navigation, a members promo and ad blocks inside
// .entry-content, all of which the generic body extractor swallowed.
export const SNOWY_POST_RE = /\/\d{4}\/\d{2}\/\d{2}\/[^/]+\/$/;

export async function tocSnowyTranslations(url) {
  const doc = parseHtml(await getText(url));
  let anchors = [];
  for (const sel of [".gp-auto-toc", "ul.gp-chapter-toc-list", ".entry-content"]) {
    const root = doc.querySelector(sel);
    if (!root) continue;
    const found = [];
    root.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href") || "";
      if (SNOWY_POST_RE.test(href))
        found.push({
          href,
          text: (a.textContent || "").replace(/\s+/g, " ").trim(),
        });
    });
    if (found.length >= 3) {
      anchors = found;
      break;
    }
  }
  if (!anchors.length)
    throw new Error(
      "Snowy Translations: no chapter list found on this page — paste the series page URL (snowytranslations.com/series/...)"
    );
  const seen = new Set();
  const out = [];
  for (const { href, text } of anchors) {
    if (seen.has(href)) continue;
    if (/^(previous|next|show chapters)$/i.test(text)) continue;
    seen.add(href);
    const teaser = !text || /^read advanced chapters$/i.test(text);
    out.push({ url: href, title: teaser ? `Chapter ${out.length + 1}` : text });
  }
  return out;
}

export async function bodySnowyTranslations(url) {
  const doc = parseHtml(await getText(url));
  const container = doc.querySelector(".entry-content");
  if (!container) return "";
  stripInside(
    container,
    ".gp-chapter-toc-container, .gp-chapter-navigation, .code-block, script, style, iframe, ins, form, button"
  );
  // The "Read advanced chapters" promo paragraph (a lone link to the
  // members site) can appear anywhere in the body.
  container.querySelectorAll("p").forEach((p) => {
    const text = (p.textContent || "").replace(/\s+/g, " ").trim();
    if (/^read advanced chapters$/i.test(text)) p.remove();
  });
  // Drop the chapter-title echo ("Chapter 165 She really liked it") when it
  // leads the body; the EPUB adds its own heading.
  const firstP = container.querySelector("p");
  if (firstP) {
    const text = (firstP.textContent || "").replace(/\s+/g, " ").trim();
    if (/^chapter\s+\d+(\.\d+)?\b/i.test(text) && text.length < 140)
      firstP.remove();
  }
  return sanitizeHtml(container.innerHTML);
}
