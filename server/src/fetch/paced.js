// Fetching for sites whose Cloudflare rule blocks an address that asks too
// fast. Such a block lasts ~10 s and swallows every quick retry, so all
// requests to the site (every job, the reader, search) share one allowance
// here, and a blocked request waits the block out instead of failing.
//
// Measured 27 Dec 2026, per address: noveli.to blocks after ~7 requests in
// 10 s (6 per 10.5 s ran clean), novelphoenix.com after ~15 (13 ran clean).
import { recordFetch } from "../telemetry.js";
import { assertPublicUrl, guardedFetch } from "./guard.js";
import { DEFAULT_HEADERS, buildUrl, looksLikeChallenge } from "./http.js";

export const LOVABLE = "https://loveable-proxy-forwebtoepub.lovable.app/api/proxy?url=";
export const CF_WORKER = "https://epub-cors-proxy.telegram-cf-proxy.workers.dev/api/proxy?url=";
export const DIRECT = "";

const SITES = [
  { host: "noveli.to", max: 6, windowMs: 10_500 },
  { host: "novelphoenix.com", max: 13, windowMs: 10_200 },
];
const REST_MS = 11_000;
const MAX_WALLS = 5;

const states = new Map(); // host -> { used, resting, queue, preferred }

export function pacedSite(host) {
  const h = String(host || "").toLowerCase();
  return SITES.find((s) => h === s.host || h.endsWith(`.${s.host}`)) || null;
}

/** Shortest time (ms) the site's pace allows for this many requests. */
export function pacedDurationMs(host, requests) {
  const site = pacedSite(host);
  return site ? Math.ceil(requests / site.max) * site.windowMs : 0;
}

function stateOf(site) {
  let st = states.get(site.host);
  if (!st) {
    st = { used: 0, resting: false, queue: [], preferred: new Map() };
    states.set(site.host, st);
  }
  return st;
}

function pump(site, st) {
  while (!st.resting && st.used < site.max && st.queue.length) {
    st.used++;
    setTimeout(() => { st.used--; pump(site, st); }, site.windowMs);
    st.queue.shift()();
  }
}

/** Waits for a free request slot; urgent callers (search, lists) go first. */
function takeTurn(site, st, urgent) {
  return new Promise((resolve) => {
    if (urgent) st.queue.unshift(resolve);
    else st.queue.push(resolve);
    pump(site, st);
  });
}

function rest(site, st) {
  if (st.resting) return;
  st.resting = true;
  setTimeout(() => { st.resting = false; pump(site, st); }, REST_MS);
}

async function fetchRoute(route, url, headers, timeoutMs) {
  const r = await guardedFetch(buildUrl(route, url), {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await r.text();
  // Only a web page can be a challenge: a chapter sent as JSON may well
  // mention a turnstile in its story.
  if (r.status === 429 || (/^\s*</.test(text) && looksLikeChallenge(text)) ||
      (!r.ok && /blocked by anti-bot|anti-bot protection/i.test(text.slice(0, 5000)))) {
    throw Object.assign(new Error("Cloudflare challenge"), { wall: true });
  }
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
  return text;
}

/**
 * Text of a page or API answer from a paced site. `routes` are tried in
 * order, starting with the one that worked last. `parse` may reject an answer
 * by throwing (a proxy's own page, say), which moves on to the next route.
 */
export async function pacedGet(url, {
  routes = [CF_WORKER, LOVABLE, DIRECT],
  headers = {},
  timeoutMs = 30_000,
  urgent = false,
  parse = (text) => text,
} = {}) {
  await assertPublicUrl(url);
  const site = pacedSite(new URL(url).hostname);
  if (!site) throw new Error("Not a paced site");
  const st = stateOf(site);
  const key = routes.join(" ");
  const first = routes.indexOf(st.preferred.get(key));
  let at = Math.max(0, first);
  let walls = 0;
  let failures = 0;
  let notFound = null;
  let lastErr = null;
  while (walls < MAX_WALLS && failures < routes.length) {
    const route = routes[at++ % routes.length];
    await takeTurn(site, st, urgent || walls + failures > 0);
    try {
      const out = parse(await fetchRoute(route, url, {
        ...DEFAULT_HEADERS,
        Referer: `${new URL(url).origin}/`,
        ...headers,
      }, timeoutMs));
      st.preferred.set(key, route);
      recordFetch(route ? "proxy" : "direct");
      return out;
    } catch (e) {
      if (e?.addressNotAllowed) throw e;
      lastErr = e;
      if (e?.wall) {
        walls++;
        failures = 0; // the other routes deserve another try after the wait
        rest(site, st);
      } else {
        failures++;
        if (e?.status === 404) {
          if (notFound || !route) throw e; // two routes, or the site itself
          notFound = e;
        }
      }
    }
  }
  if (walls) {
    throw Object.assign(
      new Error("Site is blocked by anti-bot protection (Cloudflare challenge) on all routes"),
      { blocked: true }
    );
  }
  throw notFound || lastErr;
}
