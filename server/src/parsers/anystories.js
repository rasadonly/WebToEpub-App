// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml, sanitizeHtml, stripInside } from "../fetch/html.js";
import { getText, smartGetText } from "../fetch/http.js";

// Anystories: the book page lists only ~13 /chapters/ links server-side
// (ch1, ch2, latest 10). Derive the chapter URL pattern from a real link,
// then enumerate 1..total (total from the "159Chapters" text). ch160+
// returns a "JavaScript is disabled" stub with no <article> — the stop
// signal, never enumerated because the total caps the range.
export async function tocAnystories(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  let prefix = "";
  doc.querySelectorAll("a[href]").forEach((a) => {
    if (prefix) return;
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    const m = href.match(/^(.*\/chapters\/)\d+\/?$/);
    if (m) prefix = m[1];
  });
  const totalMatch = ((doc.body && doc.body.textContent) || html).match(/(\d{1,3}(?:,\d{3})+|\d+)\s*Chapters/);
  const total = totalMatch ? Number(totalMatch[1].replace(/,/g, "")) : 0;
  if (prefix && total > 0) {
    const out = [];
    for (let n = 1; n <= total; n++) {
      out.push({ url: `${prefix}${n}`, title: `Chapter ${n}` });
    }
    return out;
  }
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    if (!/\/chapters\/\d+/.test(href) || seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, title: textOf(a) || `Chapter ${out.length + 1}` });
  });
  if (!out.length) throw new Error("Anystories: no chapters found");
  return out;
}

export async function bodyAnystories(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const article = doc.querySelector("article");
  if (!article) throw new Error("Anystories: chapter prose not found");
  // <article> holds the prose DIV (class "mb-4 overflow-hidden") plus a
  // "Next Chapter" nav DIV and a fixed chapter-list sidebar DIV (~2,353
  // chars: "Chapters1. Chapter 1 … 159. Bonus Chapter" + "Zoom outZoom
  // in" — note, no space after "Chapters"). Take the prose DIV only.
  // NOTE: chapters 7+ are truncated SERVER-SIDE (only ~310 chars of prose,
  // ending mid-sentence) — no selector recovers the rest; the chapter
  // ships as-is and the truncation is documented.
  let prose = null;
  for (const child of [...article.children]) {
    if (child.tagName === "DIV" && (child.getAttribute("class") || "").includes("overflow-hidden")) {
      prose = child;
      break;
    }
  }
  if (!prose) {
    for (const child of [...article.children]) {
      if (child.tagName === "DIV") {
        prose = child;
        break;
      }
    }
  }
  if (!prose) throw new Error("Anystories: chapter prose not found");
  // Drop any promo/list chrome nested inside the prose DIV.
  for (const div of [...prose.querySelectorAll("div")]) {
    const t = (div.textContent || "").trim();
    if (t.includes("Continue Reading in App") || t.includes("Zoom outZoom in")) {
      div.remove();
    }
  }
  stripInside(prose, "script, style, ins, iframe");
  const html = sanitizeHtml(prose.innerHTML);
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("Anystories: chapter prose not found");
  }
  return html;
}
