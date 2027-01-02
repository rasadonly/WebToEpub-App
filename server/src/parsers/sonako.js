import { guardedFetch } from "../fetch/guard.js";
import { absoluteUrl, parseHtml, sanitizeHtml, stripInside } from "../fetch/html.js";
import { DEFAULT_HEADERS, tocPaginated } from "../fetch/http.js";

const SONAKO_ORIGIN = "https://sonako.fandom.com";

// The rendered wiki HTML is Cloudflare-walled for server fetches (403
// "Just a moment...", verified 2 Jan 2027) while api.php answers direct
// in ~1 s — so TOC and chapter both go through the MediaWiki API, never
// the HTML page. Bounded, so a hung API cannot stall the reader.
async function sonakoApi(params) {
  const r = await guardedFetch(`${SONAKO_ORIGIN}/api.php?${params}`, {
    headers: { ...DEFAULT_HEADERS, Accept: "application/json" },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) {
    const e = new Error(`Sonako API: HTTP ${r.status}`);
    if (r.status === 403 || r.status === 429) e.blocked = true;
    throw e;
  }
  return r.json();
}

// --- Sonako wiki (sonako.fandom.com / sonako.wikia.com): series pages are
// MediaWiki project pages; the sweep harvests wiki furniture. The series
// page's WIKITEXT (via the MW API) is the authoritative ordered chapter
// listing — filter it to the series' own prose pages, drop illustration
// pages, bare volume compilations and redlinks, order by volume.
export async function tocSonako(startUrl) {
  const u = new URL(startUrl);
  const origin = 'https://sonako.fandom.com';
  const series = decodeURIComponent(u.pathname.split('/wiki/')[1] || '').replace(/_/g, ' ').trim();
  if (!series) return [];
  const api = sonakoApi;
  const j = await api(`action=parse&page=${encodeURIComponent(series)}&prop=wikitext&format=json`);
  const wikitext = j?.parse?.wikitext?.['*'] || '';
  const seen = new Set();
  const entries = [];
  for (const m of wikitext.matchAll(/\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]/g)) {
    const title = m[1].replace(/_/g, ' ').trim();
    if (!title || seen.has(title)) continue;
    if (/^(category|file|image|mediawiki|template|help|special|sonako|user|talk)( talk| blog)?:/i.test(title)) continue;
    const low = title.toLowerCase();
    const sLow = series.toLowerCase();
    if (!(low === sLow || low.startsWith(sLow + ':') || low.startsWith(sLow + ' '))) continue;
    if (low === sLow) continue;
    if (/minh h[ọo]a/i.test(title)) continue; // illustration pages
    if (new RegExp(`^${series.replace(/[.*+?^${'{}'}()|[\]\\]/g, '\\$&')} (tập|vol\\.?|volume) \\d+(\\.\\d+)?$`, 'i').test(title)) continue; // bare volume compilations
    seen.add(title);
    entries.push(title);
  }
  // Existence filter — drop redlinks in batches of 40.
  const existing = new Set();
  const batches = Math.ceil(entries.length / 40);
  if (batches) {
    const loadBatch = (b) => {
      const batch = entries.slice((b - 1) * 40, b * 40);
      return api(`action=query&titles=${batch.map(encodeURIComponent).join('%7C')}&format=json`)
        .then((q) => ({ q, batch }));
    };
    const first = await loadBatch(1);
    const collectBatch = ({ q, batch }) => {
      const pages = q?.query?.pages || {};
      const normalized = new Map((q?.query?.normalized || []).map((n) => [n.from, n.to]));
      const validTitles = new Set(Object.values(pages).filter((pg) => !('missing' in pg)).map((pg) => pg.title));
      const items = batch
        .filter((t) => validTitles.has(normalized.get(t) || t) || validTitles.has(t))
        .map((t) => ({ url: `sonako:${t}`, title: t }));
      return { items, rawCount: batch.length };
    };
    const found = await tocPaginated({
      host: 'sonako.fandom.com', firstItems: collectBatch(first).items, totalPages: batches,
      concurrency: 4, loadPage: loadBatch, collect: collectBatch,
    });
    for (const i of found) existing.add(i.title);
  }
  const kept = entries.filter((t) => existing.has(t));
  const volOf = (t) => {
    const m = t.match(/(?:tập|vol\.?|volume)\s*(\d+(?:\.\d+)?)/i);
    return m ? parseFloat(m[1]) : Number.MAX_SAFE_INTEGER;
  };
  return kept
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (volOf(a.t) - volOf(b.t)) || (a.i - b.i))
    .map(({ t }) => ({ url: `${origin}/vi/wiki/${encodeURIComponent(t.replace(/ /g, '_')).replace(/%3A/gi, ':')}`, title: t }));
}

// Chapter body from the API's rendered text (prop=text): the same
// div.mw-content-ltr the plugin reads, without the CF-walled HTML page.
export async function bodySonako(chapterUrl) {
  const u = new URL(chapterUrl);
  const page = decodeURIComponent(u.pathname.split("/wiki/")[1] || "").replace(/_/g, " ").trim();
  if (!page) throw new Error("Sonako: no wiki page in URL");
  const j = await sonakoApi(
    `action=parse&page=${encodeURIComponent(page)}&prop=text&format=json&disabletoc=1`
  );
  if (j?.error) {
    const missing = j.error.code === "missingtitle";
    throw Object.assign(
      new Error(missing ? `Sonako: page "${page}" does not exist` : `Sonako API: ${j.error.info || j.error.code}`),
      missing ? { status: 404 } : {}
    );
  }
  const doc = parseHtml(j?.parse?.text?.["*"] || "");
  const root = doc.querySelector("div.mw-content-ltr") || doc.querySelector(".mw-parser-output");
  if (!root) throw new Error("Sonako: chapter text not found");
  stripInside(root, "script, style, noscript, span.editsection, .mw-editsection, div#toc, .toc, table.navbox, .printfooter, .noprint");
  root.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("data-src") || img.getAttribute("src") || "";
    if (src) img.setAttribute("src", absoluteUrl(SONAKO_ORIGIN, src));
    img.removeAttribute("data-src");
    img.removeAttribute("srcset");
  });
  root.querySelectorAll("a[href]").forEach((a) => {
    a.setAttribute("href", absoluteUrl(SONAKO_ORIGIN, a.getAttribute("href") || ""));
  });
  const html = sanitizeHtml(root.innerHTML);
  if (html.replace(/<[^>]+>/g, "").trim().length < 20) throw new Error("Sonako: chapter text not found");
  return html;
}
