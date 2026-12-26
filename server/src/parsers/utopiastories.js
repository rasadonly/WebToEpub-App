// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml, sanitizeHtml, stripInside } from "../fetch/html.js";
import { getText, smartGetText } from "../fetch/http.js";

// UtopiaStories: single-page stories; fetch the story URL directly (never
// /, which is the 18+ splash). The text container has no class/id: take
// the <div> with the largest text length, then join its <p> elements —
// that excludes the <script> at its head and the ~190-char copyright
// footer at its tail.
export async function tocUtopiastories(url) {
  const doc = parseHtml(await getText(url));
  const title = (doc.querySelector("title")?.textContent || "").trim() || "Story";
  return [{ url: url.split("#")[0], title }];
}

export async function bodyUtopiastories(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  let best = null;
  let bestLen = 0;
  doc.querySelectorAll("div").forEach((d) => {
    const len = (d.textContent || "").trim().length;
    if (len > bestLen) {
      bestLen = len;
      best = d;
    }
  });
  if (!best || bestLen < 200) throw new Error("UtopiaStories: chapter prose not found");
  const ps = [...best.querySelectorAll("p")];
  let html = "";
  if (ps.length) {
    html = sanitizeHtml(ps.map((p) => `<p>${p.innerHTML}</p>`).join("\n"));
  } else {
    stripInside(best, "script, style, ins, iframe");
    html = sanitizeHtml(best.innerHTML);
  }
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("UtopiaStories: chapter prose not found");
  }
  return html;
}
