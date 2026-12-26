// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { getText } from "../fetch/http.js";

export async function tocMatchaNovels(url) {
  const base = url.match(/^(https?:\/\/[^/]+\/novela\/[^/?#]+)/i)?.[1];
  if (!base) throw new Error("MatchaNovels: open the novel page, not a chapter");
  const html = (await getText(base)).replace(/\\"/g, '"');
  const i = html.indexOf('"capitulos":[');
  const out = [];
  if (i >= 0) {
    const re = /\["(\d+)","[^"]*",(true|false),(null|"[^"]*")/g;
    re.lastIndex = i;
    const seg = html.slice(i, i + 400000);
    for (const m of seg.matchAll(/\["(\d+)","[^"]*",(true|false),(null|"(?:[^"\\]|\\.)*")/g)) {
      if (m[2] === "true") continue; // VIP / locked
      const name = m[3] === "null" ? "" : m[3].slice(1, -1);
      out.push({ url: `${base}/capitulo/${m[1]}`, title: name ? `Capítulo ${m[1]} - ${name}` : `Capítulo ${m[1]}` });
    }
  }
  if (!out.length) {
    for (const m of html.matchAll(/href="(\/novela\/[^"]+\/capitulo\/(\d+))"/g))
      out.push({ url: new URL(m[1], base).href, title: `Capítulo ${m[2]}` });
  }
  return dedupeByUrl(out).sort((a, b) => Number(a.url.split("/").pop()) - Number(b.url.split("/").pop()));
}
