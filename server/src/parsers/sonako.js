// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { guardedFetch } from "../fetch/guard.js";
import { DEFAULT_HEADERS } from "../fetch/http.js";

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
  const api = async (params) => {
    const r = await guardedFetch(`${origin}/api.php?${params}`, { headers: { ...DEFAULT_HEADERS, Accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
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
  for (let i = 0; i < entries.length; i += 40) {
    const batch = entries.slice(i, i + 40);
    const q = await api(`action=query&titles=${batch.map(encodeURIComponent).join('%7C')}&format=json`);
    const pages = q?.query?.pages || {};
    const normalized = new Map((q?.query?.normalized || []).map((n) => [n.from, n.to]));
    const validTitles = new Set(Object.values(pages).filter((pg) => !('missing' in pg)).map((pg) => pg.title));
    for (const t of batch) {
      const norm = normalized.get(t) || t;
      if (validTitles.has(norm) || validTitles.has(t)) existing.add(t);
    }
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
