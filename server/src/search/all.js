// One search over every catalogue in SEARCH_SITES, reporting each site as it
// answers. Shared by /api/search (all sites, streamed) and /api/<slug>/search.
import { SEARCH_SITES } from "./index.js";
import { createWorkPool } from "../workPool.js";

const KEEP_MS = 10 * 60 * 1000;
const KEEP_EMPTY_MS = 2 * 60 * 1000;
const MAX_KEPT = 1500;
const SITE_TIMEOUT_MS = 15_000;

const pool = createWorkPool(24); // all visitors together
const kept = new Map(); // key -> { promise, until, waiting }

/** Search one site. Repeats within a few minutes, and the same search made by
 *  two visitors at once, reuse one request. Failures are never kept. */
export function searchSite(site, query, limit = 10, { waitUntil } = {}) {
  const key = `${site.slug}|${limit}|${query.trim().toLowerCase().replace(/\s+/g, " ")}`;
  let entry = kept.get(key);
  if (!entry || entry.until < Date.now()) {
    entry = { until: Infinity, waiting: 0 };
    const mine = entry;
    entry.promise = pool.run(() => {
      // Everyone who asked has left before it was this site's turn.
      if (!mine.waiting) throw new Error("cancelled");
      return site.fn(query, limit);
    });
    entry.promise.then(
      (results) => { mine.until = Date.now() + (results.length ? KEEP_MS : KEEP_EMPTY_MS); },
      () => { if (kept.get(key) === mine) kept.delete(key); },
    );
    kept.delete(key);
    kept.set(key, entry);
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
  }
  const held = entry;
  held.waiting++;
  const release = () => { held.waiting--; };
  const left = waitUntil ? Promise.race([held.promise, waitUntil]) : held.promise;
  return left.finally(release);
}

/** Search every site; `onSite` gets one report per site. A slow site is
 *  reported as failed after `timeoutMs`, but its answer is still kept. */
export async function searchAll(query, { limit = 10, onSite, signal, sites = SEARCH_SITES, timeoutMs = SITE_TIMEOUT_MS } = {}) {
  let done = 0;
  let stop;
  const stopped = new Promise((_, reject) => {
    stop = () => reject(new Error("cancelled"));
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
  stopped.catch(() => {});
  await Promise.all(sites.map(async (site) => {
    let timer;
    const report = { site: site.domain, results: [] };
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), timeoutMs); });
      report.results = await searchSite(site, query, limit, { waitUntil: Promise.race([timeout, stopped]) });
    } catch (e) {
      report.error = String(e?.message || e).slice(0, 160);
    }
    clearTimeout(timer);
    if (!signal?.aborted) onSite?.({ ...report, done: ++done, total: sites.length });
  }));
  signal?.removeEventListener("abort", stop);
}
