// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml, sanitizeHtml, stripInside } from "../fetch/html.js";
import { getText, smartGetText } from "../fetch/http.js";

export async function tocFanficAuthors(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/([^/]+)\//);
  if (!m) throw new Error("FanficAuthors: no story slug in URL");
  const story = m[1];
  const indexUrl = `${u.origin}/${story}/index/`;
  const doc = parseHtml(await getText(indexUrl));
  const byNum = new Map();
  let epilogue = null;
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(indexUrl, a.getAttribute("href") || "");
    if (href.includes("/reviews/") || !href.includes(`/${story}/`)) return;
    const cm = href.match(/\/Chapter_(\d+)\//);
    if (cm) {
      const num = Number(cm[1]);
      if (!byNum.has(num)) {
        byNum.set(num, { url: href, title: textOf(a) || `Chapter ${num}`, _num: num });
      }
      return;
    }
    if (href.includes(`/${story}/Epilogue/`) && !epilogue) {
      epilogue = { url: href, title: textOf(a) || "Epilogue" };
    }
  });
  const out = [...byNum.values()]
    .sort((x, y) => x._num - y._num)
    .map(({ url, title }) => ({ url, title }));
  if (epilogue) out.push(epilogue);
  if (!out.length) throw new Error("FanficAuthors: no chapters found");
  return out;
}

export async function bodyFanficAuthors(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const story = doc.querySelector("div.story");
  if (!story) throw new Error("FanficAuthors: chapter prose not found");
  // The chapter nav (Previous / Chapter 1..N / Epilogue / Next) sits INSIDE
  // div.story, top and bottom. Remove elements whose text is only nav
  // words, bottom-up so a nav container is judged after its links are gone.
  const NAV_SEQ = /^(\s*(Previous|Next|Chapter\s+\d+|Epilogue)\s*)+$/;
  for (const el of [...story.querySelectorAll("*")].reverse()) {
    if (NAV_SEQ.test(el.textContent || "")) el.remove();
  }
  stripInside(story, "script, style, ins, iframe");
  const html = sanitizeHtml(story.innerHTML);
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("FanficAuthors: chapter prose not found");
  }
  return html;
}
