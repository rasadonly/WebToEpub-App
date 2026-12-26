// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml, sanitizeHtml } from "../fetch/html.js";
import { getText, smartGetText } from "../fetch/http.js";

export async function tocPhoenixsong(url) {
  const doc = parseHtml(await getText(url));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll('select[name="chao"] option[value]').forEach((o) => {
    const href = absoluteUrl(url, o.getAttribute("value") || "");
    if (!href || seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, title: textOf(o) || `Chapter ${out.length + 1}` });
  });
  if (!out.length) throw new Error("PhoenixSong: no chapters found");
  return out;
}

export async function bodyPhoenixsong(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const ps = [...doc.querySelectorAll("p")];
  if (!ps.length) throw new Error("PhoenixSong: chapter prose not found");
  // Prose is bare <p>s (direct children of <body> or singly wrapped in
  // <center>). Drop the leading metadata block (Author/Story/Rating/
  // Setting/Status/Reviews/Words: lines + leading --- separators) and keep
  // everything after, including short dialogue one-liners.
  const META = /^(Author|Story|Rating|Setting|Status|Reviews|Words):/;
  let i = 0;
  while (i < ps.length) {
    const t = (ps[i].textContent || "").trim();
    if (META.test(t) || t === "---") i++;
    else break;
  }
  const kept = ps.slice(i);
  if (!kept.length) throw new Error("PhoenixSong: chapter prose not found");
  const html = sanitizeHtml(kept.map((p) => `<p>${p.innerHTML}</p>`).join("\n"));
  if (html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("PhoenixSong: chapter prose not found");
  }
  return html;
}
