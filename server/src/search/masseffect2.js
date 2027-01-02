// masseffect2 catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText, warmJar } from "../fetch/http.js";

// Search masseffect2.in (uCoz GET /search/?q=... — the form's real param is
// q, not ?query= which returns a homepage-ish page. Results are
// /publ/<section>-<id>-<n>-<m> chapter links, which is exactly what the
// TOC walker takes as its start URL).
export async function searchMasseffect2(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  // Cold /search/ answers 403 (_ck check); warming the homepage cookie
  // jar first makes it answer (verified 2 Jan 2027). www canonical host.
  await warmJar("https://www.masseffect2.in/").catch(() => {});
  const html = await smartGetText(
    `https://www.masseffect2.in/search/?q=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) continue;
    if (raw.startsWith("/")) raw = "https://www.masseffect2.in" + raw;
    const m = raw.match(/masseffect2\.in(\/publ\/\d+-\d+-\d+-\d+)(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://www.masseffect2.in${m[1]}`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}
