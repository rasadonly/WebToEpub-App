// mvlempyr catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
// --- MVLEmpyr search (mvlempyr.io): the catalogue API has no working
// server-side search (the `search` param always returns empty — titles
// live in a meta field WordPress search cannot see), so fetch the whole
// catalogue (12,557 novels) once and filter in memory. The catalogue is
// cached for 6 hours; the first search after a cold start takes ~15 s
// (7 parallel page fetches), later searches are instant. The site's own
// advanced-search page does the same thing in the browser (IndexedDB).
const MVLEMPYR_API = "https://chap.heliosarchive.online/wp-json/wp/v2/mvl-novels";

const MVLEMPYR_ORIGIN = "https://www.mvlempyr.io";

let mvlempyrCatalogue = null;

let mvlempyrCatalogueAt = 0;

const MVLEMPYR_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

async function mvlempyrCatalogueLoad() {
  const now = Date.now();
  if (mvlempyrCatalogue && now - mvlempyrCatalogueAt < MVLEMPYR_CACHE_TTL_MS) {
    return mvlempyrCatalogue;
  }
  const PER = 2000;
  const r1 = await fetch(`${MVLEMPYR_API}?per_page=1`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(30000),
  });
  if (!r1.ok) throw new Error(`MVLEmpyr catalogue HTTP ${r1.status}`);
  const total = parseInt(r1.headers.get("x-wp-total") || "0", 10);
  if (!total) throw new Error("MVLEmpyr catalogue is empty");
  const pages = Math.ceil(total / PER);
  const chunks = await Promise.all(
    Array.from({ length: pages }, (_, i) =>
      fetch(`${MVLEMPYR_API}?per_page=${PER}&page=${i + 1}`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(60000),
      })
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => [])
    )
  );
  const list = chunks
    .flat()
    .filter(Boolean)
    .map((n) => ({
      name: n?.name || "",
      slug: n?.slug || "",
      chapters: typeof n?.["total-chapters"] === "number" ? n["total-chapters"] : 0,
      author: n?.["author-name"] || "",
    }))
    .filter((n) => n.name && n.slug);
  if (!list.length) throw new Error("MVLEmpyr catalogue is empty");
  mvlempyrCatalogue = list;
  mvlempyrCatalogueAt = now;
  return list;
}

export async function searchMvlempyr(query, limit = 10) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const list = await mvlempyrCatalogueLoad();
  const parts = q.split(/\s+/).filter(Boolean);
  const out = [];
  for (const n of list) {
    const hay = `${n.name} ${n.author}`.toLowerCase();
    if (!parts.every((p) => hay.includes(p))) continue;
    out.push({
      title: n.name,
      url: `${MVLEMPYR_ORIGIN}/novel/${n.slug}`,
      chapters: n.chapters,
      author: n.author,
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}
