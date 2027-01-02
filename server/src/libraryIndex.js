// Server-side cache of the Community Library file list so browsers get the
// whole list in one compressed request instead of crawling the dataset.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = process.env.HF_LIBRARY_REPO || "prasaduser/webtoepub-library";
const REFRESH_MS = 10 * 60_000;
const CACHE_FILE = path.join(os.tmpdir(), "library-index.json");

let index = null; // { at, repo, f: [[path, size], ...] }
let refreshing = null;

try {
  const d = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
  if (d && Array.isArray(d.f) && d.f.length) index = d;
} catch { /* no saved copy */ }

function authHeaders() {
  const t = (process.env.HF_LIBRARY_TOKEN || process.env.HUGGINGFACE_TOKEN || process.env.HF_TOKEN || "").trim();
  return t ? { Authorization: `Bearer ${t}` } : {};
}

async function paged(url) {
  const out = [];
  let pages = 0;
  while (url && pages < 100) {
    let res;
    for (let attempt = 0; attempt < 4; attempt++) {
      res = await fetch(url, { headers: authHeaders(), signal: AbortSignal.timeout(30_000) });
      if (res.status !== 429) break;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
    if (!res.ok) throw new Error(`HF tree ${res.status}`);
    const page = await res.json();
    if (!Array.isArray(page)) break;
    out.push(...page);
    pages++;
    const next = (res.headers.get("link") || "").match(/<([^>]+)>;\s*rel="next"/);
    url = next && page.length ? next[1] : null;
  }
  return out;
}

async function build() {
  const base = `https://huggingface.co/api/datasets/${REPO}/tree/main/`;
  const top = await paged(`${base}books?limit=1000`);
  // Keep only [path, size] pairs, never the full HF entry objects: holding
  // all ~49k entries as objects plus the mapped pairs plus the JSON string
  // blew the 380 MB heap at startup (OOM crash loop, 20 Nov 2026). Raw
  // entries are processed per page and discarded.
  const f = [];
  const dirs = [];
  for (const e of top) {
    if (e?.type === "directory") dirs.push(e.path);
    else if (e?.type === "file") f.push([e.path, e.size ?? null]);
  }
  const queue = [...dirs];
  const worker = async () => {
    while (queue.length) {
      const d = queue.shift();
      const entries = await paged(`${base}${d.split("/").map(encodeURIComponent).join("/")}?recursive=true&limit=1000`);
      for (const e of entries) {
        if (e?.type === "file") f.push([e.path, e.size ?? null]);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, dirs.length) }, worker));
  if (!f.length) throw new Error("empty listing");
  // A drastically shorter list is probably a partial crawl; keep the fuller
  // one. 50% rather than 90%: a deliberate library cleanup can legitimately
  // remove a large share of files, and a 90% guard would reject the cleaned
  // listing forever and keep serving the stale index.
  if (index && f.length < index.f.length * 0.5) throw new Error(`partial listing ${f.length}/${index.f.length}`);
  index = { at: Date.now(), repo: REPO, f };
  fs.promises.writeFile(CACHE_FILE, JSON.stringify(index)).catch(() => {});
  return index;
}

export function refreshLibraryIndex() {
  if (!refreshing) {
    refreshing = build()
      .catch((e) => { console.warn("[library-index]", e.message); return index; })
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

/** Take a deleted file out of the list at once; the next refresh confirms it. */
export function dropFromLibraryIndex(file) {
  if (index) index = { ...index, f: index.f.filter(([p]) => p !== file) };
}

export async function getLibraryIndex() {
  if (!index) return refreshLibraryIndex();
  if (Date.now() - index.at > REFRESH_MS) refreshLibraryIndex();
  return index;
}

export function startLibraryIndex() {
  refreshLibraryIndex();
  setInterval(refreshLibraryIndex, REFRESH_MS).unref();
}

/** Normalised title/query for library matching (mirrors librarySearch.ts). */
export function normaliseLibrarySearch(value) {
  return String(value || "").normalize("NFKC").toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/\.(epub|txt)$/i, "")
    .replace(/[\u2019'`]/g, "")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim();
}

function librarySearchScore(bookTitle, wanted) {
  const title = normaliseLibrarySearch(bookTitle);
  const query = normaliseLibrarySearch(wanted);
  if (!title || !query || title.length < 3 || query.length < 3) return 0;
  if (title === query) return 1;
  if (title.includes(query)) return 0.85;
  if (query.includes(title) && title.length / query.length >= 0.75) return 0.85;
  const titleWords = new Set(title.split(" ").filter((w) => w.length > 1));
  const queryWords = query.split(" ").filter((w) => w.length > 1);
  if (queryWords.length < 2) return 0;
  const hits = queryWords.filter((w) => titleWords.has(w)).length;
  // Every query word present (any order / extra title words) is a match
  // even when the title is much longer than the query.
  if (hits === queryWords.length) return 0.8;
  return hits / Math.max(queryWords.length, titleWords.size);
}

/** Top library matches for a search-panel query, biggest copy per title.
 *  The panel used to download the whole ~5 MB / 57k-book list on the
 *  phone and score it locally; any failure/timeout silently showed no
 *  matches. This answers from the server index in one tiny response. */
export function searchLibraryMatches(files, query, titleFromPath, limit = 3) {
  const best = new Map();
  for (const [path, size] of files || []) {
    if (!/\.epub(\.txt)?$/i.test(path)) continue;
    if (typeof size === "number" && size < 100 * 1024) continue;
    const title = titleFromPath(path);
    const score = librarySearchScore(title, query);
    if (score < 0.75) continue;
    const chapters = Number((path.match(/-ch(\d+)-[a-z0-9]{6}\.epub(\.txt)?$/i) || [])[1]) || undefined;
    const date = (path.match(/books\/(\d{4}-\d{2}-\d{2})\//) || [])[1];
    const book = {
      path, title: title.replace(/\b\w/g, (c) => c.toUpperCase()), size: typeof size === "number" ? size : undefined,
      chapters, uploadedAt: date ? `${date}T00:00:00Z` : undefined, score,
    };
    const key = normaliseLibrarySearch(title).replace(/\s/g, "") || path;
    const cur = best.get(key);
    const better = !cur || score > cur.score ||
      (score === cur.score && ((chapters || 0) > (cur.chapters || 0) ||
        ((chapters || 0) === (cur.chapters || 0) && (book.size || 0) > (cur.size || 0))));
    if (better) best.set(key, book);
  }
  return [...best.values()]
    .sort((a, b) => b.score - a.score || (b.size || 0) - (a.size || 0))
    .slice(0, limit);
}

