// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml, sanitizeHtml, stripInside } from "../fetch/html.js";
import { getText, smartGetText } from "../fetch/http.js";

// --- Fanfic singles (wpd.my build, 6 Dec 2026) ---

export async function tocMediaminer(url) {
  const doc = parseHtml(await getText(url));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    if (!href.includes("/fanfic/c/") || seen.has(href)) return;
    seen.add(href);
    const title = textOf(a).replace(/\s*\(\s*Chapter \d+\s*\)\s*$/i, "").trim();
    out.push({ url: href, title: title || textOf(a) });
  });
  if (!out.length) throw new Error("MediaMiner: no chapters found");
  return out;
}

export async function bodyMediaminer(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  // div#content opens with a ~700–900-char breadcrumb/title/author header,
  // and the header lives INSIDE the <article> too: an H1 breadcrumb
  // ("... ❯ <Story> ❯ ..."), a "[ A - All Readers ]" ratings div, and a
  // .post-meta div ("By: ..."). Drop those leading header children; the
  // prose div (75,694 chars on ch1) follows.
  const article = doc.querySelector("div#content article");
  let html = "";
  if (article) {
    for (const child of [...article.children]) {
      const t = (child.textContent || "").trim();
      const cls = child.getAttribute("class") || "";
      if (
        child.tagName === "H1" ||
        cls.includes("post-meta") ||
        /All Readers|❯/.test(t)
      ) {
        child.remove();
      } else break;
    }
    stripInside(article, "script, style, ins, iframe");
    html = sanitizeHtml(article.innerHTML);
  }
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    html =
      extractWithSelector(doc, "div#content article") ||
      extractWithSelector(doc, "div#content");
  }
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("MediaMiner: chapter prose not found");
  }
  return html;
}
