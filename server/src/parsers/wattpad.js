// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { extractWithSelector, parseHtml, sanitizeHtml, stripInside } from "../fetch/html.js";
import { UA, getJson, getText } from "../fetch/http.js";
import JSZip from "jszip";

/** POSTs to /api/reader/get, rotating egress routes when Turnstile blocks one. */

/** True when a block of text is mostly non-Latin (i.e. still needs translating). */

/** One call to a public translate endpoint. Returns "" when the route fails. */

/**
 * Translates raw paragraphs to English. Paragraphs are sent in small batches
 * separated by a newline; when the batch comes back with a different paragraph
 * count we re-translate that batch one paragraph at a time so nothing is lost
 * or misaligned (this was the cause of chapters staying in Chinese).
 */

export function wattpadStoryId(url) {
  return url.match(/story\/([0-9]+)/)?.[1] || null;
}

/** The story a chapter (part) address such as wattpad.com/123-title belongs to. */
async function wattpadStoryIdOfPart(url) {
  const partId = url.match(/wattpad\.com\/([0-9]+)/)?.[1];
  if (!partId) return null;
  try {
    const part = await getJson(`https://www.wattpad.com/api/v3/story_parts/${partId}?fields=id,groupId`);
    if (part?.groupId) return part.groupId;
  } catch (e) {
    if (e?.blocked) throw e;
  }
  throw new Error("Wattpad: could not find the story for this chapter address — use the story page address instead");
}

// Whole-book ZIP shortcut (verified live 2026-12-06, re-verified
// 2026-12-22): one request returns every part's HTML keyed by part id.
// Primed at TOC time, consumed by bodyWattpad; any failure falls back
// to per-part API fetches.
export const wattpadZipCache = new Map();

// partId -> { html, at }
export async function primeWattpadZip(storyId) {
  try {
    const r = await fetch(
      `https://www.wattpad.com/apiv2/?m=storytext&group_id=${storyId}&output=zip`,
      { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30000) }
    );
    if (!r.ok) return;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) return;
    const zip = await JSZip.loadAsync(buf);
    const now = Date.now();
    for (const [name, file] of Object.entries(zip.files)) {
      if (file.dir) continue;
      const html = await file.async("string");
      if (html.trim().length > 20) wattpadZipCache.set(name, { html, at: now });
    }
    if (wattpadZipCache.size > 20000) {
      for (const [k, v] of wattpadZipCache) if (now - v.at > 3600_000) wattpadZipCache.delete(k);
    }
  } catch { /* fallback: per-part fetches */ }
}

export async function tocWattpad(url) {
  const storyId = wattpadStoryId(url) || (await wattpadStoryIdOfPart(url));
  if (!storyId) throw new Error("Wattpad: could not extract story ID");
  const json = await getJson(
    `https://www.wattpad.com/api/v3/stories/${storyId}?fields=id,title,parts(id,title,url)`
  );
  const parts = json?.parts || [];
  if (!parts.length) throw new Error("Wattpad: no chapters found");
  await primeWattpadZip(storyId);
  return parts.map((p, i) => ({
    url: p.url?.startsWith("http") ? p.url : `https://www.wattpad.com/${p.id}`,
    title: p.title || `Chapter ${i + 1}`,
  }));
}

export async function bodyWattpad(url) {
  const partId = url.match(/wattpad\.com\/(\d+)/)?.[1];
  let html = partId ? (wattpadZipCache.get(partId)?.html || "") : "";
  if (!html && partId) {
    try {
      const json = await getJson(
        `https://www.wattpad.com/api/v3/story_parts/${partId}?fields=id,title,text`
      );
      if ((json?.text || "").trim().length > 20) html = json.text;
    } catch {
      /* fall through */
    }
  }
  if (!html) {
    html = extractWithSelector(
      parseHtml(await getText(url)),
      ".part-content, pre.part-content, [data-field='text']"
    );
  }
  if (!html) return "";

  // --- Sanitize for EPUB XML validity ---
  // 1. Remove social-share / footer sections that contain mailto: and tracking URLs
  const doc = parseHtml(`<div id="_wp_root">${html}</div>`);
  const root = doc.querySelector("#_wp_root");

  // Remove share/send buttons, report links, author profile badges, follow buttons, and promoted stories
  stripInside(root, [
    "figure.media-share",
    ".share-buttons",
    "[class*='share']",
    "[class*='social']",
    "a[href^='mailto:']",
    "a[href*='utm_source']",
    "a[href*='utm_medium']",
    ".report-story",
    ".author-info",
    ".follow-button",
    ".reading-widget",
    ".promoted-stories-container",
    ".left-rail",
    ".right-rail",
    "#sticky-nav",
    ".sidebar",
    ".share-tools",
    ".part-footer-actions",
    ".component-wrapper",
    ".carousel-indicators",
    ".social-icons-container",
    ".image-options-container",
    "a[href*='pinterest']",
    "a[href*='facebook.com/sharer']",
    "a[href*='twitter.com/intent']",
    "a[href*='tumblr.com']"
  ].join(", "));

  // 2. Fix bare & in all attribute values (& not followed by word chars + ;)
  //    Walk every element and re-encode href/src/action attrs
  const fixAmpersand = (val) =>
    val ? val.replace(/&(?![a-zA-Z#]\w{0,6};)/g, "&amp;") : val;

  root.querySelectorAll("[href], [src], [action], [data-url]").forEach((el) => {
    for (const attr of ["href", "src", "action", "data-url"]) {
      const v = el.getAttribute(attr);
      if (v) {
        let clean = fixAmpersand(v);
        clean = clean.replace(/"/g, "&quot;");
        el.setAttribute(attr, clean);
      }
    }
  });

  return sanitizeHtml(root.innerHTML);
}
