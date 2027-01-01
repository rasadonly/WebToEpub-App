// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { bodyGeneric } from "../fetch/generic.js";
import { DEFAULT_HEADERS, fetchPagesComplete } from "../fetch/http.js";

// --- Konkon (konkon.ink, the new home of Zetro Translations): a Nuxt front
// over a public API at api-k.konkon.ink. The SSR series page exposes only a
// slice of the chapters and the chapter page renders "not found" while
// loading via the API, so both TOC and content come from the API.
export const KONKON_API = 'https://api-k.konkon.ink/api/public';

export async function konkonGet(path) {
  const r = await fetch(`${KONKON_API}${path}`, { headers: { ...DEFAULT_HEADERS, Accept: 'application/json' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

export async function tocKonkon(startUrl) {
  const u = new URL(startUrl);
  const slug = u.pathname.match(/^\/read\/([a-z0-9-]+)\/?$/i)?.[1];
  if (!slug) return [];
  const byId = new Map();
  const collect = (j) => {
    for (const vol of j?.data?.volumes || []) {
      const chs = [...(vol.chapters || [])].sort((a, b) => (a.sort_order ?? a.order ?? 0) - (b.sort_order ?? b.order ?? 0));
      for (const c of chs) {
        if (!byId.has(c.id)) byId.set(c.id, { url: `https://konkon.ink/read/chapter/${c.id}/${c.slug}`, title: c.title || `Chapter ${c.order ?? ''}`.trim() });
      }
    }
  };
  const first = await konkonGet(`/novels/${encodeURIComponent(slug)}`);
  collect(first);
  const lastPage = first?.data?.chapters_pagination?.last_page || 1;
  const pages = Array.from({ length: Math.min(lastPage, 50) - 1 }, (_, i) => i + 2);
  const rest = await fetchPagesComplete(pages, 8, (p) =>
    konkonGet(`/novels/${encodeURIComponent(slug)}?page=${p}`));
  rest.forEach(collect);
  return [...byId.values()];
}

export async function bodyKonkon(chapterUrl) {
  const id = new URL(chapterUrl).pathname.match(/\/read\/chapter\/(\d+)/)?.[1];
  if (!id) return bodyGeneric(chapterUrl, 'article');
  const j = await konkonGet(`/chapters/${id}`);
  const content = j?.data?.content;
  if (typeof content === 'string' && content.trim()) return content;
  // Coin-locked chapters return no content field at all (paywall by design).
  throw new Error('Chapter is locked on konkon.ink (no public content)');
}
