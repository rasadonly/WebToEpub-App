// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { parseHtml, sanitizeHtml, stripInside } from "../fetch/html.js";
import { getText, smartGetText } from "../fetch/http.js";

export async function tocLcfanfic(url) {
  const doc = parseHtml(await getText(url));
  const h1 = doc.querySelector("h1");
  const title =
    textOf(h1) ||
    (doc.querySelector("title")?.textContent || "").replace(/\s+by\s+.*$/i, "").trim() ||
    "Story";
  return [{ url: url.split("#")[0], title }];
}

export async function bodyLcfanfic(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const main = doc.querySelector("main");
  if (!main) throw new Error("Lcfanfic: chapter prose not found");
  // The story header (title, author, rating, summary, story size) sits
  // inside <main> at the top. Drop leading children while they look like
  // header lines; prose follows.
  for (const child of [...main.children]) {
    const t = (child.textContent || "").trim();
    if (
      child.tagName === "H1" ||
      t.length === 0 ||
      /^(Read in other|By\s)/i.test(t) ||
      /(Summary:|Story Size:|Rated:|Submitted:)/.test(t)
    ) {
      child.remove();
    } else break;
  }
  stripInside(main, "script, style, ins, iframe");
  const html = sanitizeHtml(main.innerHTML);
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("Lcfanfic: chapter prose not found");
  }
  return html;
}
