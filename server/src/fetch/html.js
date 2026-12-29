// HTML helpers — moved verbatim from fetcher.js (Step 7, pure move).
import { parseHTML } from "linkedom";

export function parseHtml(html) {
  // Plain-text chapters (nifty.org serves text/plain): linkedom drops
  // bare text outside any tag, so wrap it before parsing.
  const raw = String(html ?? "");
  const wrapped = /<(?:html|head|body|div|p|article|main|section|table|ul|ol|li|h[1-6]|a|span|pre|script|style|option|select|input|img|br|hr|meta|title|form|button|label|textarea|iframe|video|source|link|nav|header|footer|aside|figure|blockquote|code|em|strong|td|tr|th)[\s>/]/i.test(raw)
    ? raw
    : `<html><body><article>${raw.split(/\n\s*\n/).map((p) => `<p>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, " ")}</p>`).join("")}</article></body></html>`;
  const doc = parseHTML(wrapped).document;
  // linkedom preserves attribute case, but every selector in this codebase
  // queries lowercase names (a[href], getAttribute("href"), .class
  // selectors). Old-school pages written in UPPERCASE HTML (PageByPage
  // Books and friends) are otherwise completely invisible to the parser:
  // their anchors exist in the DOM yet a[href] matches none of them.
  // Lowercase every attribute name once, centrally, so all downstream
  // selectors work on every page regardless of the author's casing.
  for (const el of doc.querySelectorAll("*")) {
    for (const attr of [...el.attributes]) {
      const lower = attr.name.toLowerCase();
      if (lower !== attr.name) {
        el.setAttribute(lower, attr.value);
        el.removeAttribute(attr.name);
      }
    }
  }
  return doc;
}

/** Plain text of a title captured from raw HTML: tags dropped, entities
 *  decoded, whitespace (including non-breaking spaces) collapsed. */
export function plainText(html) {
  let text = String(html || "").replace(/<[^>]+>/g, " ");
  if (text.includes("&")) text = parseHTML(`<p>${text.replace(/</g, "&lt;")}</p>`).document.querySelector("p").textContent;
  return text.replace(/\s+/g, " ").trim();
}

export function unwrapProxyUrl(url) {
  if (!url) return url;
  if (url.includes("/api/proxy?url=") || url.includes("?url=")) {
    try {
      const match = url.match(/[?&]url=([^&]+)/);
      if (match) {
        // The proxy URL-encodes the target href, whose & arrives as
        // %26amp%3B (the original HTML had &amp;). One decode leaves a
        // literal "&amp;" which breaks query matching (e.g. chapter=);
        // normalise it to & here, centrally, for every parser.
        return decodeURIComponent(match[1]).replace(/&amp;/g, "&");
      }
    } catch {}
  }
  return url;
}

export function absoluteUrl(base, rel) {
  // Some sites (Tapas) ship hrefs wrapped in literal quotes and escaped
  // newlines: '"/episode/3618438/"\n'. Left alone they encode to
  // %22/episode/3618438/%22/n and every chapter 404s.
  let clean = String(rel ?? "").replace(/\\[nrt]/g, "").replace(/[\s\u0000-\u001f]+/g, "");
  while (/^[\\"'][\s\S]*[\\"']$/.test(clean) && clean.length > 1) clean = clean.slice(1, -1);
  try {
    return unwrapProxyUrl(new URL(clean, base).href);
  } catch {
    return unwrapProxyUrl(clean);
  }
}

export function stripInside(root, selector) {
  root.querySelectorAll(selector).forEach((n) => n.remove());
}

/**
 * Fix bare & in href/src/action attribute values so EPUB's XML parser
 * doesn't throw "attributes construct error". Runs on every returned chunk.
 */
export function sanitizeHtml(html) {
  if (!html) return "";
  // Replace & not already part of a named/numeric entity with &amp;
  // This handles href="?a=1&b=2" → href="?a=1&amp;b=2"
  return html.replace(
    /(<[^>]+?(?:href|src|action|data-url|data-href)\s*=\s*["'])([^"']*)(["'])/gi,
    (_, before, val, after) =>
      before + val.replace(/&(?![a-zA-Z#]\w{0,6};)/g, "&amp;") + after
  );
}

export function splitSelectors(selectors) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of String(selectors || "")) {
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

export function extractWithSelector(doc, selectors) {
  for (const sel of splitSelectors(selectors)) {
    // Largest match wins: first match is often a teaser/sidebar stub.
    let el = null;
    try {
      const all = [...doc.querySelectorAll(sel)];
      el = all.sort((a, b) => (b.textContent || "").length - (a.textContent || "").length)[0] || null;
    } catch { el = null; }
    if (el) {
      stripInside(el, "script, style, ins, iframe, .ad, .ads, .advertisement, a[href*='utm_source'], a[href^='mailto:'], [hidden], .noprint, .mw-editsection, sup.reference");
      // Hidden elements carry machine data (template JSON, microformats,
      // decoy text), never readable prose - drop them too.
      el.querySelectorAll("[style]").forEach((n) => {
        if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(n.getAttribute("style") || "")) n.remove();
      });
      return sanitizeHtml(el.innerHTML);
    }
  }
  return "";
}

/** Boilerplate strip (built 29 Nov 2026, shipped 22 Dec at his word):
 *  wide containers drag in nav/comments/share/toolbar and duplicate
 *  leading headings. Conservative: only known-junk selectors and
 *  exact boilerplate lines; never touches prose paragraphs. */
export function cleanChapterContent(html) {
  if (!html || html.length < 200) return html;
  try {
    const doc = parseHtml(`<div id="_cc_root">${html}</div>`);
    const root = doc.querySelector("#_cc_root");
    if (!root) return html;
    stripInside(root, [
      "nav", "header", "footer", "form", "aside",
      "[class*='comment']", "[id*='comment']",
      "[class*='share']", "[class*='social']",
      "[class*='toolbar']", "[class*='breadcrumb']",
      "[class*='chapter-nav']", "[class*='chapternav']",
      "[class*='prev-next']", "[class*='pagination']",
      "[class*='related']", "[class*='recommend']",
      "[class*='advert']", "[id*='advert']",
    ].join(", "));
    const BOILER = /^(previous chapter|next chapter|table of contents|chapter list|home|report (this )?chapter|bookmark|add to library|read (more|online)|advertisement|ads by|please (enable|disable) (javascript|adblock).*|if you (find|see) any errors.*|tip:.*|you can use (left|right) arrow.*)$/i;
    root.querySelectorAll("p, div, span, li").forEach((el) => {
      if (el.children.length === 0) {
        const t = (el.textContent || "").trim();
        if (t && t.length < 120 && BOILER.test(t)) el.remove();
      }
    });
    // Duplicate leading headings (title shown twice).
    const heads = [...root.querySelectorAll("h1, h2, h3")];
    const seen = new Set();
    for (const h of heads) {
      const t = (h.textContent || "").trim().toLowerCase();
      if (t && seen.has(t)) h.remove();
      else if (t) seen.add(t);
    }
    // Unwrap leftover links (keep text).
    root.querySelectorAll("a").forEach((a) => {
      const parent = a.parentNode;
      if (!parent) return;
      while (a.firstChild) parent.insertBefore(a.firstChild, a);
      a.remove();
    });
    const out = root.innerHTML.replace(/<!--[\s\S]*?-->/g, "");
    // Safety: never lose a big chunk of prose to cleaning.
    const strip = (x) => x.replace(/<[^>]+>/g, "").trim().length;
    return strip(out) >= strip(html) * 0.7 ? out : html;
  } catch {
    return html;
  }
}

