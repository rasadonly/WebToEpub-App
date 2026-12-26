// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// Ficbook (ficbook.net, React app): the story page /readfic/<id> is a
// contents page ("Содержание") listing parts as <li class="part"> links
// /readfic/<id>/<partId>#part_content (two links per part — the second is
// the #comments link, filtered out here). Part URLs are opaque internal
// ids, never /N (those 404). A oneshot's story page IS part 1 (h2
// "Часть N", .part_text present) — return it as the single chapter.
export async function tocFicbook(url) {
  const m = String(url).match(/\/readfic\/([^/?#]+)/);
  if (!m) throw new Error("Ficbook: no story id in URL");
  const base = `https://ficbook.net/readfic/${m[1]}`;
  const doc = parseHtml(await getText(base));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("li.part a[href]").forEach((a) => {
    const href = absoluteUrl(base, a.getAttribute("href") || "");
    if (!href.includes("#part_content")) return;
    const clean = href.split("#")[0];
    if (seen.has(clean)) return;
    seen.add(clean);
    out.push({ url: clean, title: textOf(a) || `Part ${out.length + 1}` });
  });
  if (out.length) return out;
  if (doc.querySelector(".part_text")) {
    const h2 = doc.querySelector("h2");
    return [{ url: base, title: textOf(h2) || "Part 1" }];
  }
  throw new Error("Ficbook: no parts found");
}
