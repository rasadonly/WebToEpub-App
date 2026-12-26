// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml, sanitizeHtml, stripInside } from "../fetch/html.js";
import { getText, smartGetText } from "../fetch/http.js";

export async function tocReadonlymind(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/@([^/]+)\/([^/]+)/);
  if (!m) throw new Error("ReadonlyMind: no author/story in URL");
  const base = `${u.origin}/@${m[1]}/${m[2]}/`;
  const doc = parseHtml(await getText(base));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("section#chapter-list a[href]").forEach((a) => {
    const href = absoluteUrl(base, a.getAttribute("href") || "");
    if (!href.startsWith(base) || seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, title: textOf(a) || `Chapter ${out.length + 1}` });
  });
  if (out.length) return out;
  // Fallback: chapters are sequential /N/ — probe until the first 404.
  for (let n = 1; n <= 100; n++) {
    const chapterUrl = `${base}${n}/`;
    try {
      await getText(chapterUrl);
    } catch (e) {
      if (e?.status === 404) break;
      if (out.length) throw new Error("Incomplete chapter list: a chapter page could not be loaded — please try again");
      break;
    }
    out.push({ url: chapterUrl, title: `Chapter ${n}` });
  }
  if (!out.length) throw new Error("ReadonlyMind: no chapters found");
  return out;
}

export async function bodyReadonlymind(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const article = doc.querySelector("article");
  if (!article) throw new Error("ReadonlyMind: chapter prose not found");
  // <article> opens with a header block (title / chapter / author / tags).
  // Drop a leading <header> and any leading child carrying the tags line,
  // and strip the <nav> elements (one before the epigraph, one after the
  // prose — "First chapter / Story index / Next chapter >") as well.
  // (Every page's <h1> is literally "Age verification required" — not the
  // title; use <title> for that instead.)
  for (const child of [...article.children]) {
    const t = (child.textContent || "").trim();
    if (child.tagName === "HEADER" || /Tags:/.test(t) || t === "Age verification required") {
      child.remove();
    } else break;
  }
  stripInside(article, "script, style, ins, iframe, nav");
  const html = sanitizeHtml(article.innerHTML);
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("ReadonlyMind: chapter prose not found");
  }
  return html;
}
