/**
 * Heroku backend client.
 *
 * When enabled, conversions run on the server so they keep going after the
 * user closes the tab. When disabled (admin toggle), the app falls back to the
 * original in-browser WebToEpub pipeline — nothing else changes.
 */

const ENABLED_KEY = 'backendEnabled';
const URL_KEY = 'backendUrl';
const JOB_KEY = 'backendJobId';

export const HEROKU_BACKEND_URL = 'https://link-to-epub-37130-dfa858b712fc.herokuapp.com';
export const NORTHFLANK_BACKEND_URL = 'https://http--webtoepub--x8x9vf48w98g.code.run';
export const RENDER_BACKEND_URL = 'https://webtoepub-server.onrender.com';
export const DEFAULT_BACKEND_URL = HEROKU_BACKEND_URL;

/**
 * Backends in use. Heroku only for now (user, 2026-12-01) — Northflank and
 * Render are disabled, no load balancing. To re-enable, add their URLs
 * back here. NORTHFLANK_BACKEND_URL / RENDER_BACKEND_URL below stay
 * defined so re-enabling is a one-line change.
 */
export const BACKEND_URLS: readonly string[] = [HEROKU_BACKEND_URL];

/**
 * Hostnames that have a dedicated server-side parser in fetcher.js.
 * For everything else the browser engine (WebToEpub parsers) handles it.
 */
export const BACKEND_SUPPORTED_HOSTS: readonly string[] = [
  'freewebnovel.com',
  'novelfire.net', 'novelfire.com', 'novelfire.io',
  'novgo.com', 'novgo.net',
  'novelbuddy.com', 'novelbuddy.io',
  'novelarrow.com',
  'novelfull.com', 'novelfull.net',
  'wattpad.com',
  'scribblehub.com',
  'readnovelfull.com', 'allnovelfull.com', 
  'syosetu.com', 'kakuyomu.jp',
  'novelcool.com',
  'fanfiction.net',
  'wuxiaworld.site', 
  'zenithtls.com',
];

/**
 * Sites that are having trouble right now (verified live 2026-11-30).
 * Downloads from these hosts are routed to the Heroku server instead of
 * the load-balanced pool — Heroku is the default, most-tested backend.
 * Evidence: ~/workspace/failing-sites-investigation-2026-11-30.md
 * - webnovel.com, fanfiction.net: hard Cloudflare-blocked on all three
 *   backends (even the chapter list fails). Heroku is no better, but it
 *   is the default and the one place a future fix would land first.
 * - shanghaifantasy.com, czbooks.net, mydramanovel.com, mochistar.org:
 *   rate-limited under the 16-way chapter burst; a gentle 2-at-a-time
 *   throttle is pending deploy. Until then they are flaky on every
 *   backend and Heroku is the steadiest of the three.
 * Remove a host here once it converts reliably again.
 */
export const HEROKU_ONLY_HOSTS: readonly string[] = [
  'fanfiction.net',
  'shanghaifantasy.com',
  'czbooks.net',
  'mydramanovel.com',
  'mochistar.org',
];

/** True when a novel URL belongs to a site routed to Heroku only. */
export function hostNeedsHeroku(url: string | undefined): boolean {
  if (!url) return false;
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return HEROKU_ONLY_HOSTS.some(h => host === h || host.endsWith(`.${h}`));
}

/** Domains reported live by the backend's /api/sites (404 entries). */
const SITES_CACHE_KEY = 'backend_sites_v1';
let dynamicHosts: Set<string> | null = null;
let dynamicHostsPromise: Promise<Set<string>> | null = null;

function readSitesCache(): Set<string> | null {
  try {
    const raw = localStorage.getItem(SITES_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at: number; domains: string[] };
    if (!parsed?.domains?.length) return null;
    if (Date.now() - parsed.at > 24 * 60 * 60 * 1000) return null;
    return new Set(parsed.domains);
  } catch {
    return null;
  }
}

/** Loads (and caches for a day) the full domain list the backend can parse. */
export async function loadBackendHosts(): Promise<Set<string>> {
  if (dynamicHosts) return dynamicHosts;
  const cached = readSitesCache();
  if (cached) {
    dynamicHosts = cached;
    return cached;
  }
  if (dynamicHostsPromise) return dynamicHostsPromise;
  dynamicHostsPromise = (async () => {
    try {
      const { domains } = await api<{ domains: string[] }>('/api/sites', undefined, 20_000);
      const set = new Set((domains || []).map(d => d.replace(/^www\./, '').toLowerCase()));
      if (set.size) {
        dynamicHosts = set;
        try {
          localStorage.setItem(
            SITES_CACHE_KEY,
            JSON.stringify({ at: Date.now(), domains: [...set] })
          );
        } catch { /* quota */ }
        return set;
      }
    } catch { /* offline / old backend */ }
    return new Set(BACKEND_SUPPORTED_HOSTS.map(h => h.toLowerCase()));
  })();
  const result = await dynamicHostsPromise;
  dynamicHostsPromise = null;
  return result;
}

function matches(host: string, hosts: Iterable<string>): boolean {
  for (const h of hosts) if (host === h || host.endsWith('.' + h)) return true;
  return false;
}

/** Synchronous check — returns true for any valid web URL. Backend handles all sites (404 site parsers + generic fallback). */
export function isBackendSupportedUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Authoritative check — returns true for any valid web URL. */
export async function isBackendSupportedUrlAsync(url: string): Promise<boolean> {
  return isBackendSupportedUrl(url);
}

/** URL format for the Heroku CORS proxy — use as a drop-in CORS proxy. */
export function backendProxyUrl(): string {
  return `${getBackendUrl()}/api/proxy?url=`;
}

/** Backends confirmed healthy by the last health check (round-robin pool). */
let activePool: string[] = [...BACKEND_URLS];
// Random start so different visitors don't all begin on the same server.
let poolCursor = Math.floor(Math.random() * BACKEND_URLS.length);

export function getBackendUrl(): string {
  const stored = localStorage.getItem(URL_KEY);
  if (stored) {
    const cleaned = stored.trim().replace(/\/$/, '');
    // Drop pins to backends that are no longer in use (e.g. a stale
    // Northflank/Render pin) so traffic can't leak to a disabled backend.
    if (cleaned.includes('hf.space') || cleaned.includes('huggingface.co') || !BACKEND_URLS.includes(cleaned)) {
      localStorage.removeItem(URL_KEY);
    } else {
      return cleaned;
    }
  }

  if (activePool.length > 0) {
    const url = activePool[poolCursor % activePool.length];
    poolCursor++;
    return url.replace(/\/$/, '');
  }
  return DEFAULT_BACKEND_URL.replace(/\/$/, '');
}

/** Current job count reported by a backend, or null when unreachable. */
async function backendLoad(base: string, timeoutMs: number): Promise<number | null> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${base.replace(/\/$/, '')}/health`, { signal: ctrl.signal });
    if (!r.ok) return null;
    const ct = r.headers.get('content-type') || '';
    if (!ct.includes('application/json')) return null;
    const data = await r.json().catch(() => ({}));
    return typeof data.jobs === 'number' ? data.jobs : 0;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Picks the backend with the fewest running jobs so work actually spreads
 * across available servers.
 */
export async function pickLeastLoadedBackend(): Promise<string> {
  const stored = localStorage.getItem(URL_KEY);
  if (stored) {
    const cleaned = stored.trim().replace(/\/$/, '');
    if (cleaned.includes('hf.space') || cleaned.includes('huggingface.co') || !BACKEND_URLS.includes(cleaned)) {
      localStorage.removeItem(URL_KEY);
    } else {
      return cleaned;
    }
  }

  const loads = await Promise.all(
    BACKEND_URLS.map(async (url) => ({
      url,
      jobs: await backendLoad(url, 12_000),
    }))
  );
  const up = loads.filter((l) => l.jobs !== null) as { url: string; jobs: number }[];
  if (!up.length) return getBackendUrl();
  activePool = up.map((l) => l.url);
  up.sort((a, b) => a.jobs - b.jobs);
  return up[0].url.replace(/\/$/, '');
}

/**
 * The admin-pinned backend URL, if one is stored. Null means no pin:
 * jobs load-balance across every backend in BACKEND_URLS.
 */
export function getPinnedBackendUrl(): string | null {
  const stored = localStorage.getItem(URL_KEY);
  if (!stored) return null;
  const cleaned = stored.trim().replace(/\/$/, '');
  if (cleaned.includes('hf.space') || cleaned.includes('huggingface.co') || !BACKEND_URLS.includes(cleaned)) {
    localStorage.removeItem(URL_KEY);
    return null;
  }
  return cleaned;
}

/** Display name for a backend URL (Heroku / Northflank / Render / hostname). */
export function backendName(url: string): string {
  const clean = String(url || '').replace(/\/$/, '');
  if (clean === HEROKU_BACKEND_URL) return 'Heroku';
  if (clean === NORTHFLANK_BACKEND_URL) return 'Northflank';
  if (clean === RENDER_BACKEND_URL) return 'Render';
  try {
    return new URL(clean).hostname;
  } catch {
    return clean;
  }
}

export interface BackendStatus {
  url: string;
  name: string;
  up: boolean;
  jobs: number;
  runningJobs: number;
  queuedJobs: number;
}

/** Live /health status for every backend in the pool (admin panel). */
export async function backendStatuses(): Promise<BackendStatus[]> {
  const results = await Promise.all(
    BACKEND_URLS.map(async (url) => {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 12_000);
      try {
        const r = await fetch(`${url.replace(/\/$/, '')}/health`, { signal: ctrl.signal });
        if (!r.ok) throw new Error('health failed');
        const data = await r.json().catch(() => ({}));
        return {
          url,
          name: backendName(url),
          up: true,
          jobs: typeof data.jobs === 'number' ? data.jobs : 0,
          runningJobs: typeof data.runningJobs === 'number' ? data.runningJobs : 0,
          queuedJobs: typeof data.queuedJobs === 'number' ? data.queuedJobs : 0,
        };
      } catch {
        return { url, name: backendName(url), up: false, jobs: 0, runningJobs: 0, queuedJobs: 0 };
      } finally {
        window.clearTimeout(timer);
      }
    })
  );
  return results;
}

export interface CombinedStats {
  activeJobs: number;
  activeUsers: number;
  backendsUp: number;
}

/**
 * Combined live stats across the backends actually in use. Jobs run on
 * exactly one backend, so activeJobs is a plain sum. Visitors are counted
 * per backend, but one visitor polls every backend, so the same visitor id
 * appears on each — activeUsers is the UNION of the visitor-id sets, not
 * the sum, so nobody is counted twice.
 */
export async function fetchCombinedStats(uid: string, origin: string): Promise<CombinedStats | null> {
  const pinned = getPinnedBackendUrl();
  const targets = pinned ? [pinned] : [...BACKEND_URLS];
  const results = await Promise.all(
    targets.map(async (base) => {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 12_000);
      try {
        const res = await fetch(
          `${base.replace(/\/$/, '')}/api/stats?uid=${encodeURIComponent(uid)}&origin=${encodeURIComponent(origin)}`,
          { signal: ctrl.signal }
        );
        if (!res.ok) throw new Error('stats failed');
        return await res.json();
      } catch {
        return null;
      } finally {
        window.clearTimeout(timer);
      }
    })
  );
  const up = results.filter((r): r is Record<string, unknown> => r !== null);
  if (!up.length) return null;
  let activeJobs = 0;
  const seenUsers = new Set<string>();
  for (const r of up) {
    activeJobs += typeof r.activeJobs === 'number' ? r.activeJobs : 0;
    const visitors = Array.isArray(r.visitors) ? r.visitors : [];
    for (const id of visitors) if (typeof id === 'string') seenUsers.add(id);
  }
  // Fall back to the per-backend counts when a backend predates the
  // visitors list (e.g. mid-deploy): at worst the same visitor is
  // counted once per backend instead of once overall.
  const activeUsers = seenUsers.size > 0
    ? seenUsers.size
    : Math.max(...up.map((r) => (typeof r.activeUsers === 'number' ? r.activeUsers : 0)));
  return { activeJobs, activeUsers, backendsUp: up.length };
}

export function isBackendEnabled(): boolean {
  const raw = localStorage.getItem(ENABLED_KEY);
  // Default: on (server-side conversion is faster and survives tab close).
  return raw === null ? true : raw === 'true';
}

export function setBackendEnabled(enabled: boolean) {
  localStorage.setItem(ENABLED_KEY, String(enabled));
}

export interface BackendJob {
  id: string;
  status: 'queued' | 'running' | 'done' | 'done_with_errors' | 'error' | 'cancelled';
  phase: string;
  total: number;
  completed: number;
  failed: number;
  title: string;
  error: string | null;
  size: number;
  filename: string;
  ready: boolean;
  /** Source table-of-contents URL (the job's link). */
  tocUrl?: string;
  /** Submitter's per-browser visitor id (random token, not personal data). */
  uid?: string;
  /** Chapter range the job was submitted with, so it can be retried exactly. */
  chapterRange?: { useAll?: boolean; start?: number; end?: number } | null;
  /** Custom content selector the job was submitted with. */
  selector?: string;
  createdAt?: number;
  updatedAt?: number;
  libraryUrl?: string;
  libraryPageUrl?: string;
  libraryStatus?: 'uploading' | 'saved' | 'failed';
  libraryError?: string;
  /** 'raw' for machine-translated books. */
  kind?: string;
}

export interface BackendChapter {
  url: string;
  title: string;
}

async function api<T>(path: string, init?: RequestInit, timeoutMs = 60_000, base?: string): Promise<T> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${(base || getBackendUrl()).replace(/\/$/, '')}${path}`, { ...init, signal: ctrl.signal });
    if (!r.ok) {
      // Surface the server's own error message (e.g. the NovelCool manga
      // notice) instead of a bare status code.
      const body = await r.json().catch(() => null);
      const msg = body && typeof body.error === 'string' ? body.error : `Backend error ${r.status}`;
      throw Object.assign(new Error(msg), { status: r.status });
    }
    const ct = r.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      throw new Error('Server returned HTML instead of JSON');
    }
    return (await r.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export interface NoveliSearchResult {
  title: string;
  url: string;
  chapters: number;
  author: string;
  language: string;
  source: string;
}

/** Search every server catalogue in one streamed request; one call per site. */
export async function searchAllServerSites(
  query: string,
  onSite: (site: string, results: NoveliSearchResult[], done: number, total: number) => void,
  signal: AbortSignal,
): Promise<void> {
  const r = await fetch(`${getBackendUrl()}/api/search?q=${encodeURIComponent(query)}&limit=10`, { signal });
  if (!r.ok || !r.body) throw new Error(`Search error ${r.status}`);
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (rest + value).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const report = JSON.parse(line);
      onSite(report.site || '', report.results || [], report.done, report.total);
    }
  }
}

// SEARCH-WRAPPERS-START: GENERATED by scripts/sync-registry.mjs from
// registry.json search.sites — do not edit by hand. Add a search site in
// server/src/search/index.js, then build + sync + validate.
/** Search noveli.to catalogue on the server (generated, Step 9). */
export async function searchNoveliBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/noveli/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search novelroll.com catalogue on the server (generated, Step 9). */
export async function searchNovelRollBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/novelroll/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search novelping.com catalogue on the server (generated, Step 9). */
export async function searchNovelPingBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/novelping/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search readnovel.eu catalogue on the server (generated, Step 9). */
export async function searchReadNovelEuBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/readnoveleu/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search read-novel.com catalogue on the server (generated, Step 9). */
export async function searchReadNovelBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/readnovel/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search nobadnovel.com catalogue on the server (generated, Step 9). */
export async function searchNoBadNovelBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/nobadnovel/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search mvlempyr.io catalogue on the server (generated, Step 9). */
export async function searchMvlempyrBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/mvlempyr/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search alphapolis.co.jp catalogue on the server (generated, Step 9). */
export async function searchAlphapolisBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/alphapolis/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search asianovel.net catalogue on the server (generated, Step 9). */
export async function searchAsianovelBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/asianovel/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search dasuitl.com catalogue on the server (generated, Step 9). */
export async function searchDasuitlBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/dasuitl/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search novelbuddy.me catalogue on the server (generated, Step 9). */
export async function searchNovelbuddyBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/novelbuddy/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search novelphoenix.com catalogue on the server (generated, Step 9). */
export async function searchNovelphoenixBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/novelphoenix/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search truyenfull.live catalogue on the server (generated, Step 9). */
export async function searchTruyenfullBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/truyenfull/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search chireads.com catalogue on the server (generated, Step 9). */
export async function searchChireadsBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/chireads/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search novelfrance.fr catalogue on the server (generated, Step 9). */
export async function searchNovelFranceBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/novelfrance/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search xperimentalhamid.com catalogue on the server (generated, Step 9). */
export async function searchXperimentalhamidBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/xperimentalhamid/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search psychfic.com catalogue on the server (generated, Step 9). */
export async function searchPsychficBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/psychfic/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search siye.co.uk catalogue on the server (generated, Step 9). */
export async function searchSiyeBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/siye/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search midnightwhispers.net catalogue on the server (generated, Step 9). */
export async function searchMidnightwhispersBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/midnightwhispers/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search mtt.just-once.net catalogue on the server (generated, Step 9). */
export async function searchMttBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/mtt/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search narutofic.org catalogue on the server (generated, Step 9). */
export async function searchNarutoficBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/narutofic/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search walkingtheplank.org catalogue on the server (generated, Step 9). */
export async function searchWalkingtheplankBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/walkingtheplank/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search whofic.com catalogue on the server (generated, Step 9). */
export async function searchWhoficBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/whofic/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search gluttonyfiction.com catalogue on the server (generated, Step 9). */
export async function searchGluttonyfictionBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/gluttonyfiction/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search mediaminer.org catalogue on the server (generated, Step 9). */
export async function searchMediaminerBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/mediaminer/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search althistory.com catalogue on the server (generated, Step 9). */
export async function searchAlthistoryBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/althistory/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search pmdfanfiction.com catalogue on the server (generated, Step 9). */
export async function searchPmdfanfictionBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/pmdfanfiction/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search touchfluffytail.org catalogue on the server (generated, Step 9). */
export async function searchTouchfluffytailBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/touchfluffytail/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search trekfanfiction.net catalogue on the server (generated, Step 9). */
export async function searchTrekfanfictionBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/trekfanfiction/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search fictionalley-archive.org catalogue on the server (generated, Step 9). */
export async function searchFictionalleyBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/fictionalley/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search storiesofarda.com catalogue on the server (generated, Step 9). */
export async function searchStoriesofardaBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/storiesofarda/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search readonlymind.com catalogue on the server (generated, Step 9). */
export async function searchReadonlymindBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/readonlymind/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search adult-fanfiction.org catalogue on the server (generated, Step 9). */
export async function searchAdultfanfictionBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/adultfanfiction/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search masseffect2.in catalogue on the server (generated, Step 9). */
export async function searchMasseffect2Books(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/masseffect2/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search fiction.live catalogue on the server (generated, Step 9). */
export async function searchFictionLiveBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/fictionlive/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search baka-tsuki.org catalogue on the server (generated, Step 9). */
export async function searchBakaTsukiBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/bakatsuki/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search mtl-novel.com catalogue on the server (generated, Step 9). */
export async function searchMtlNovelBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/mtlnovel/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search alicesw.com catalogue on the server (generated, Step 9). */
export async function searchAliceswBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/alicesw/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search webnovelonline.com catalogue on the server (generated, Step 9). */
export async function searchWebNovelOnlineBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/webnovelonline/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search sonako.fandom.com catalogue on the server (generated, Step 9). */
export async function searchSonakoBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/sonako/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search utopiastories.com catalogue on the server (generated, Step 9). */
export async function searchUtopiastoriesBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/utopiastories/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search literotica.com catalogue on the server (generated, Step 9). */
export async function searchLiteroticaBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/literotica/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search inkitt.com catalogue on the server (generated, Step 9). */
export async function searchInkittBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/inkitt/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}

/** Search translation sites catalogue on the server (generated, Step 9). */
export async function searchBookListBooks(
  query: string,
  limit = 10
): Promise<NoveliSearchResult[]> {
  const data = await api<{ results: NoveliSearchResult[] }>(
    `/api/booklist/search?q=${encodeURIComponent(query)}&limit=${limit}`
  );
  return data?.results || [];
}
// SEARCH-WRAPPERS-END

async function pingBackend(base: string, timeoutMs = 15_000): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${base.replace(/\/$/, '')}/health`, { signal: ctrl.signal });
    if (!r.ok) return false;
    const ct = r.headers.get('content-type') || '';
    if (!ct.includes('application/json')) return false;
    const data = await r.json().catch(() => null);
    return Boolean(data && (data.status === 'ok' || typeof data.jobs === 'number'));
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

export type TocResult = { chapters: BackendChapter[]; meta: Record<string, string>; complete: boolean; total: number };
export interface BackendTocOptions {
  mode?: 'reader' | 'convert';
  signal?: AbortSignal;
  onProgress?: (p: { pagesDone: number; pagesTotal: number | null; emitted: number }) => void;
}
const novGoTocCache = new Map<string, { expires: number; result: Promise<TocResult> }>();

// Converter never-short rule: this resolves ONLY with a complete TOC
// (stream done {complete:true} or the legacy endpoint's full list).
// Partial batches may have been delivered via onBatch as a preview; on
// rejection the caller MUST discard them, never convert them as complete.
export async function backendToc(
  tocUrl: string,
  selector = '',
  onBatch?: (items: BackendChapter[], meta?: Record<string, string>) => void,
  opts: BackendTocOptions = {}
): Promise<TocResult> {
  const base = getBackendUrl();
  const host = new URL(tocUrl).hostname;
  if (!/(^|\.)novgo\.(net|com|org)$/i.test(host) || opts.signal) {
    return fetchBackendToc(tocUrl, selector, onBatch, base, opts);
  }
  const key = JSON.stringify([base, tocUrl, selector]);
  const existing = novGoTocCache.get(key);
  if (existing && existing.expires > Date.now()) {
    const result = await existing.result;
    onBatch?.(result.chapters, result.meta);
    return result;
  }
  for (const [oldKey, entry] of novGoTocCache) {
    if (entry.expires <= Date.now()) novGoTocCache.delete(oldKey);
  }
  if (novGoTocCache.size >= 8) {
    const oldest = novGoTocCache.keys().next().value;
    if (oldest) novGoTocCache.delete(oldest);
  }
  const entry = { expires: Infinity, result: Promise.resolve<TocResult>({ chapters: [], meta: {}, complete: false, total: 0 }) };
  entry.result = fetchBackendToc(tocUrl, selector, onBatch, base, opts).then(result => {
    if (!result.chapters.length || !result.complete) novGoTocCache.delete(key);
    else entry.expires = Date.now() + 30_000;
    return result;
  }).catch(error => {
    novGoTocCache.delete(key);
    throw error;
  });
  novGoTocCache.set(key, entry);
  return entry.result;
}

async function fetchBackendToc(
  tocUrl: string,
  selector = '',
  onBatch?: (items: BackendChapter[], meta?: Record<string, string>) => void,
  base = getBackendUrl(),
  opts: BackendTocOptions = {}
): Promise<TocResult> {
  const mode = opts.mode === 'reader' ? 'reader' : 'convert';
  const streamUrl = `${base}/api/toc/stream?url=${encodeURIComponent(tocUrl)}&selector=${encodeURIComponent(selector)}&mode=${mode}`;
  const allChapters: BackendChapter[] = [];
  const seenUrls = new Set<string>();
  let meta: Record<string, string> = {};
  let doneComplete = false;
  let doneTotal: number | null = null;
  let streamError: Error | null = null;

  const ctrl = new AbortController();
  const onExternalAbort = () => ctrl.abort();
  if (opts.signal) {
    if (opts.signal.aborted) ctrl.abort();
    else opts.signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  // Idle budget: reader = 30s between batches/progress (pings do NOT reset
  // it; no total cap while progress arrives). Converter = 60s ping idle,
  // so a slow-but-alive crawl is never abandoned into a short list.
  let timer = 0;
  const armIdle = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => ctrl.abort(), mode === 'reader' ? 30_000 : 60_000);
  };
  armIdle();
  try {
    const r = await fetch(streamUrl, { signal: ctrl.signal });
    if (!r.ok || !r.body) throw new Error(`Stream error ${r.status}`);

    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue; // Ignore malformed frames, not explicit server errors.
        }
        if (obj.type === 'chapters' && Array.isArray(obj.items)) {
          armIdle();
          const fresh = (obj.items as BackendChapter[]).filter(c => c?.url && !seenUrls.has(c.url) && seenUrls.add(c.url));
          allChapters.push(...fresh);
          if (fresh.length) onBatch?.(fresh);
        } else if (obj.type === 'meta') {
          armIdle();
          const { type: _t, ...rest } = obj;
          meta = rest;
          onBatch?.([], meta);
        } else if (obj.type === 'progress') {
          armIdle();
          opts.onProgress?.({ pagesDone: obj.pagesDone || 0, pagesTotal: obj.pagesTotal ?? null, emitted: obj.emitted || allChapters.length });
        } else if (obj.type === 'ping') {
          if (mode !== 'reader') armIdle();
        } else if (obj.type === 'error') {
          streamError = new Error(obj.message || 'TOC stream failed');
        } else if (obj.type === 'done') {
          doneComplete = obj.complete === true;
          doneTotal = typeof obj.total === 'number' ? obj.total : null;
        }
      }
    }
    if (streamError) throw streamError;
    if (!doneComplete) throw new Error('Chapter list did not finish loading');
    // Authoritative total check: batches must account for the whole book.
    if (doneTotal !== null && allChapters.length < doneTotal) {
      throw new Error(`Chapter list incomplete (${allChapters.length} of ${doneTotal})`);
    }
    return { chapters: allChapters, meta, complete: true, total: doneTotal ?? allChapters.length };
  } catch (e) {
    window.clearTimeout(timer);
    if (opts.signal?.aborted) throw e; // race loser: cancelled, no fallback crawl
    // Fallback: legacy buffered endpoint, which shares the same server
    // crawl and only answers with the complete list (or an error).
    // Partial stream batches are never returned as a finished TOC.
    const result = await api<{ chapters: BackendChapter[]; meta: Record<string, string> }>(
      `/api/toc?url=${encodeURIComponent(tocUrl)}&selector=${encodeURIComponent(selector)}`,
      undefined,
      120_000,
      base
    );
    if (!Array.isArray(result.chapters)) throw new Error('Chapter list did not finish loading');
    const fresh = result.chapters.filter(c => c?.url && !seenUrls.has(c.url));
    if (fresh.length) onBatch?.(fresh, result.meta);
    return { chapters: result.chapters, meta: result.meta || meta, complete: true, total: result.chapters.length };
  } finally {
    window.clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Fetch one chapter's content from the server — the same site parsers the
 * EPUB converter uses, so sites whose pages the in-browser engine cannot
 * read still load. Throws when the server cannot fetch the chapter.
 */
export async function backendChapter(chapterUrl: string): Promise<string> {
  const data = await api<{ content?: string; error?: string }>(
    `/api/chapter?url=${encodeURIComponent(chapterUrl)}`,
    undefined,
    75_000
  );
  if (!data?.content?.trim()) throw new Error(data?.error || 'Server returned an empty chapter');
  return data.content;
}

export async function backendStartJob(payload: {
  tocUrl?: string;
  chapters?: BackendChapter[];
  metadata: Record<string, string>;
  options?: Record<string, unknown>;
  selector?: string;
}): Promise<BackendJob> {
  // Send the job to whichever server is least busy right now, then pin it
  // there — jobs live in that server's memory. Include this browser's
  // visitor id so the Admin Panel can show who submitted the job.
  // Sites in HEROKU_ONLY_HOSTS always go to Heroku instead of the pool
  // (they are having trouble on the other servers). If Heroku doesn't
  // answer, fall back to the least-loaded backend rather than failing.
  const pinned = getPinnedBackendUrl();
  const needsHeroku = !pinned && hostNeedsHeroku(payload.tocUrl);
  let base = pinned ?? (needsHeroku ? HEROKU_BACKEND_URL : await pickLeastLoadedBackend());
  const post = (b: string) => api<BackendJob>('/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, uid: getVisitorId() }),
  }, 60_000, b);
  let job: BackendJob;
  try {
    job = await post(base);
  } catch (e) {
    if (!needsHeroku) throw e;
    base = await pickLeastLoadedBackend();
    job = await post(base);
  }
  saveActiveJobId(job.id, base);
  return job;
}

/**
 * This browser's per-visitor id: a random token kept in localStorage, the
 * same one LiveStats reports to /api/stats. Not personal data — it only
 * lets the Admin Panel group jobs by the browser that submitted them.
 */
/**
 * Live-reader tracking (2 Jan 2027): count unique readers toward the
 * 200-unique goal. Sends only this browser's random visitor id, the
 * event kind, and the source HOST — never the book URL, title, or
 * chapter. The server hashes the id before storing. Fire-and-forget:
 * tracking must never delay or break reading.
 */
function postReaderEvent(event: 'open' | 'chapter', host: string): void {
  void fetch(`${getBackendUrl()}/api/reader/event`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uid: getVisitorId(), event, host }),
    keepalive: true,
  }).catch(() => { /* best effort */ });
}

export function trackReaderEvent(event: 'open' | 'chapter', sourceUrl: string): void {
  try {
    const host = new URL(sourceUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (host) postReaderEvent(event, host);
  } catch { /* not a URL: nothing to track */ }
}

/**
 * Read EPUB (library/community cards) counts as a live-reader viewer
 * toward the same 200-unique goal (user's word, 2 Jan 2027). The
 * source is reported under this fixed library host — never the book
 * title/handle — so Admin by-host shows library readers separately
 * from source-site readers, while the unique count stays one person
 * across both.
 */
export const LIBRARY_READER_HOST = 'library.linktoepub.com';

export function trackLibraryReaderEvent(event: 'open' | 'chapter'): void {
  try { postReaderEvent(event, LIBRARY_READER_HOST); } catch { /* best effort */ }
}

export function getVisitorId(): string {
  try {
    let id = localStorage.getItem('visitorId');
    if (!id) {
      id = `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem('visitorId', id);
    }
    return id;
  } catch {
    return 'unknown';
  }
}

/** What the server reports about itself alongside its job list. */
export interface AdminSnapshot {
  jobs: BackendJob[];
  /** Counts since the last restart: { jobs: { done, error, … }, toc: { … }, … }. */
  telemetryTotals?: Record<string, Record<string, number>>;
  /** Unique live readers vs the 200 goal (durable Supabase counts). */
  readerTracking?: {
    uniqueReaders: number;
    goal: number;
    remaining: number;
    goalReached: boolean;
    opens: number;
    chapters: number;
    byHost: { host: string; uniqueReaders: number; opens: number; chapters: number }[];
    durable: boolean;
  };
  server?: { uptime: number; memoryMb: number };
}

/** Every job the server holds, newest first, plus its counters (admin only). */
export async function fetchAdminSnapshot(): Promise<AdminSnapshot> {
  return api<AdminSnapshot>('/api/jobs', { headers: adminHeaders() }, 20_000, HEROKU_BACKEND_URL);
}

const errorStatus = (e: unknown) => (e as { status?: number })?.status;

/** True when the server refused the saved password (not when it was busy). */
export const isWrongPassword = (e: unknown) => errorStatus(e) === 401;

/**
 * Check a password and remember it in this browser when it is right. Throws
 * with a message to show otherwise. The panel must open while the server is
 * down too, so then the login service is asked directly.
 */
export async function adminLogin(password: string): Promise<void> {
  const before = getAdminSecret();
  setAdminSecret(password);
  try {
    await fetchAdminSnapshot();
  } catch (e) {
    if (!isWrongPassword(e) && errorStatus(e) !== 429) {
      const { supabase } = await import('@/integrations/supabase/client');
      const { data, error } = await supabase.functions.invoke('admin-login', { body: { password } });
      if (!error && data?.ok) return;
      setAdminSecret(before);
      if ((error as { context?: { status?: number } } | null)?.context?.status !== 401) {
        throw new Error('The server could not be reached. Check your connection and try again.');
      }
    }
    setAdminSecret(before);
    throw new Error(errorStatus(e) === 429 ? (e as Error).message : 'Wrong password.');
  }
}

/** Cancel anyone's job (Admin Panel). */
export async function cancelAdminJob(job: BackendJob): Promise<void> {
  await api(`/api/jobs/${job.id}/cancel`, { method: 'POST', headers: adminHeaders() }, 15_000, HEROKU_BACKEND_URL);
}

/** The server hands out finished books, and raw translations with gaps. */
export function canDownloadJob(job: BackendJob): boolean {
  return job.ready || (job.kind === 'raw' && job.status === 'done_with_errors');
}

/** Address of a finished job's EPUB; the server names the file. */
export const adminJobDownloadUrl = (job: BackendJob) => `${HEROKU_BACKEND_URL}/api/jobs/${job.id}/download`;

/**
 * Run a job again with the same link, title, chapter range and selector. It
 * stays the reader's job: posting it as this browser's own would replace the
 * admin's conversion in progress.
 */
export async function retryAdminJob(job: BackendJob): Promise<void> {
  await api('/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tocUrl: job.tocUrl,
      metadata: { title: job.title },
      options: job.chapterRange ? { chapterRange: job.chapterRange } : undefined,
      selector: job.selector || undefined,
      uid: job.uid,
    }),
  }, 60_000, HEROKU_BACKEND_URL);
}

/** One library file as the Admin Panel shows it. */
export interface LibraryEntry {
  path: string;
  size: number;
  title: string;
  url: string;
}

/** Every EPUB in the shared library, newest first, for the Admin Panel. */
export async function fetchAdminLibrary(): Promise<LibraryEntry[]> {
  const { f, repo } = await api<{ at: number; repo: string; f: [string, number][] }>(
    '/api/library', { cache: 'no-cache' }, 30_000, HEROKU_BACKEND_URL,
  );
  return (f || [])
    .filter(([p]) => /\.epub$/i.test(p))
    .sort((a, b) => (b[0] > a[0] ? 1 : -1))
    .map(([path, size]) => ({
      path,
      size: size || 0,
      title: path.split('/').pop()?.replace(/\.epub$/i, '').replace(/[-_]/g, ' ') || path,
      url: `https://huggingface.co/datasets/${repo}/resolve/main/${path.split('/').map(encodeURIComponent).join('/')}?download=true`,
    }));
}

/** Admin secret (Admin Panel): stored only in this browser. */
export function getAdminSecret(): string {
  try { return localStorage.getItem('admin_secret') || ''; } catch { return ''; }
}
export function setAdminSecret(v: string): void {
  try {
    if (v) localStorage.setItem('admin_secret', v);
    else localStorage.removeItem('admin_secret');
  } catch { /* ignore */ }
}
function adminHeaders(): Record<string, string> {
  const secret = getAdminSecret();
  return secret ? { 'x-admin-secret': secret } : {};
}

/** Delete one EPUB from the shared library (Admin Panel). */
export async function deleteLibraryFile(path: string): Promise<void> {
  await api('/api/library/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...adminHeaders() },
    body: JSON.stringify({ path }),
  }, 30_000, HEROKU_BACKEND_URL);
}

/** One site's live reachability as probed by a backend. */
export interface SiteHealth {
  domain: string;
  ok: boolean;
  status: number;
  blocked: boolean;
  ms: number;
  error?: string;
}

/** Ask the server which of the most used novel sites it can read right now. */
export async function fetchSiteHealth(): Promise<SiteHealth[]> {
  const { sites } = await api<{ at: number; sites: SiteHealth[] }>(
    '/api/sites/health', undefined, 60_000, HEROKU_BACKEND_URL,
  );
  return sites || [];
}

/** Restart the server. The platform starts the process again on its own. */
export async function restartBackend(): Promise<void> {
  await api('/api/admin/restart', { method: 'POST', headers: adminHeaders() }, 15_000, HEROKU_BACKEND_URL);
}

export async function backendJobStatus(id: string): Promise<BackendJob> {
  return api<BackendJob>(`/api/jobs/${id}`, undefined, 20_000, getJobBase(id));
}

export async function backendCancelJob(id: string): Promise<void> {
  try {
    await api(`/api/jobs/${id}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid: getVisitorId() }),
    }, 15_000, getJobBase(id));
  } finally {
    clearActiveJobId();
  }
}

/**
 * Downloads the finished EPUB as a real .epub file.
 * Fetches the file first (same approach as the Community Library download)
 * and saves it from a same-origin blob URL, so the `download` attribute is
 * honoured and a failed transfer is a real error instead of a silent
 * no-op. Resolves only after the file has arrived and the save was
 * triggered — callers clear the saved job id on success, so a failed
 * download keeps the job resumable instead of stranding it.
 */
export async function backendDownload(job: BackendJob): Promise<void> {
  const url = `${getJobBase(job.id)}/api/jobs/${job.id}/download`;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    let detail = '';
    try {
      const d = (await res.json()) as { error?: string };
      if (d?.error) detail = `: ${d.error}`;
    } catch {
      /* not a JSON error body — fall through to the status */
    }
    throw new Error(`Server download failed (${res.status})${detail}`);
  }
  const blob = await res.blob();
  if (!blob.size) throw new Error('Server returned an empty file.');
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  if (!(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) {
    throw new Error('Server did not return a valid EPUB file.');
  }
  const name = job.filename.endsWith('.epub') ? job.filename : `${job.filename}.epub`;
  const objectUrl = URL.createObjectURL(new Blob([blob], { type: 'application/epub+zip' }));
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}

// ----- session persistence (survives closing the page) -----

export function saveActiveJobId(id: string, base?: string) {
  localStorage.setItem(JOB_KEY, id);
  if (base) localStorage.setItem(`${JOB_KEY}:${id}`, base.replace(/\/$/, ''));
}

/** The backend that owns this job (jobs are not shared between servers). */
export function getJobBase(id: string): string {
  return (localStorage.getItem(`${JOB_KEY}:${id}`) || getBackendUrl()).replace(/\/$/, '');
}

export function getActiveJobId(): string | null {
  return localStorage.getItem(JOB_KEY);
}

export function clearActiveJobId() {
  localStorage.removeItem(JOB_KEY);
}

/** Polls a job until it finishes (or the poll is cancelled). */
export function pollJob(
  id: string,
  onUpdate: (job: BackendJob) => void,
  intervalMs = 1500
): () => void {
  let stopped = false;
  let failures = 0;
  const giveUp = (msg: string) => {
    stopped = true;
    clearActiveJobId();
    try { localStorage.removeItem(`${JOB_KEY}:${id}`); } catch { /* ignore */ }
    onUpdate({
      id, status: 'error', phase: 'error', total: 0, completed: 0, failed: 0, title: '',
      error: msg,
    } as BackendJob);
  };
  const tick = async () => {
    if (stopped) return;
    try {
      const job = await backendJobStatus(id);
      if (stopped) return;
      failures = 0;
      onUpdate(job);
      if (job.status === 'done' || job.status === 'done_with_errors' || job.status === 'error' || job.status === 'cancelled') return;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/\b404\b|not found/i.test(msg)) {
        giveUp('Server restarted or job expired. Please click Convert again to retry.');
        return;
      }
      failures++;
      if (failures >= 20) {
        giveUp('Lost contact with the server. Please try again in a moment.');
        return;
      }
    }
    // Back off while the server is struggling so we don't flood it.
    const delay = failures ? Math.min(intervalMs * 2 ** failures, 15_000) : intervalMs;
    if (!stopped) window.setTimeout(tick, delay);
  };
  tick();
  return () => {
    stopped = true;
  };
}
