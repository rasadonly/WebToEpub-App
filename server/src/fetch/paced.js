// Fetching for sites whose Cloudflare rule blocks an address that asks too
// fast. Such a block lasts ~10 s (a 1015 rate-limit wall can last ~60 s)
// and swallows every quick retry, so all requests to the site (every job,
// the reader, search) share one allowance here, and a blocked request
// waits the block out instead of failing.
//
// Measured 27 Dec 2026, per address: noveli.to blocks after ~7 requests in
// 10 s (6 per 10.5 s ran clean), novelphoenix.com after ~15 (13 ran clean).
import { recordFetch } from "../telemetry.js";
import { assertPublicUrl, guardedFetch } from "./guard.js";
import { DEFAULT_HEADERS, buildUrl, decodeBodyText, looksLikeChallenge } from "./http.js";

export const LOVABLE = "https://loveable-proxy-forwebtoepub.lovable.app/api/proxy?url=";
export const CF_WORKER = "https://epub-cors-proxy.telegram-cf-proxy.workers.dev/api/proxy?url=";
export const DIRECT = "";

const SITES = [
  { host: "noveli.to", max: 6, windowMs: 10_500 },
  { host: "novelphoenix.com", max: 13, windowMs: 10_200 },
];
const REST_MS = 11_000;
const REST_MAX_MS = 60_000;
const MAX_WALLS = 6;

const states = new Map(); // host -> { used, resting, queue, preferred }

// Any other site that answers and then starts to block is slowed down the same
// way for a while (27 Dec 2026: czbooks.net and asianovel.net jobs died after
// 20 and 61 chapters; 8 requests per 10.5 s ran clean on both).
const LEARNED = { max: 8, windowMs: 10_500, keepMs: 30 * 60_000 };
const learned = new Map(); // host -> { host, max, windowMs, routes, until }
const lastAnswer = new Map(); // host -> when a page last came through

export function pacedSite(host) {
  const h = String(host || "").toLowerCase();
  const fixed = SITES.find((s) => h === s.host || h.endsWith(`.${s.host}`));
  if (fixed) return fixed;
  const site = learned.get(h);
  if (site && site.until < Date.now()) { learned.delete(h); return null; }
  return site || null;
}

function remember(map, host, value) {
  if (map.size > 2000) map.clear();
  map.set(host, value);
}

/** The ordinary fetch got a page from this host. */
export function noteAnswer(host) {
  remember(lastAnswer, host, Date.now());
}

/** The ordinary fetch met a block. True when the host answered shortly before,
 *  so that it is our speed it objects to: it is paced from now on. */
export function learnPace(host, routes) {
  if (pacedSite(host)) return true;
  if (Date.now() - (lastAnswer.get(host) || 0) > 10 * 60_000) return false;
  remember(learned, host, { host, ...LEARNED, routes, until: Date.now() + LEARNED.keepMs });
  console.log(`[paced] ${host} blocks fast requests, slowing down`);
  return true;
}

function stateOf(site) {
  let st = states.get(site.host);
  if (!st) {
    st = { used: 0, resting: false, queue: [], preferred: new Map(), wallStreak: 0, lastRestAt: 0 };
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

// Rests escalate while the wall holds (11 s doubling to a 60 s cap) so a
// long 1015 wall is waited out instead of re-tripped every 11 s; a success
// or a quiet spell resets the escalation. Only paced hosts ever rest, so
// healthy sites keep full speed.
function rest(site, st) {
  if (st.resting) return;
  if (Date.now() - st.lastRestAt > 10 * 60_000) st.wallStreak = 0;
  const ms = Math.min(REST_MAX_MS, REST_MS * 2 ** st.wallStreak);
  st.wallStreak++;
  st.lastRestAt = Date.now();
  st.resting = true;
  setTimeout(() => { st.resting = false; pump(site, st); }, ms);
}

async function fetchRoute(route, url, headers, timeoutMs) {
  const r = await guardedFetch(buildUrl(route, url), {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const { text, declared, bad } = await decodeBodyText(r);
  // Only a web page can be a challenge: a chapter sent as JSON may well
  // mention a turnstile in its story.
  if (r.status === 429 || (/^\s*</.test(text) && looksLikeChallenge(text)) ||
      (!r.ok && /blocked by anti-bot|anti-bot protection/i.test(text.slice(0, 5000)))) {
    throw Object.assign(new Error("Cloudflare challenge"), { wall: true });
  }
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
  if (declared && bad > 40) throw new Error("Lossy route (charset corruption)");
  return text;
}

/**
 * Text of a page or API answer from a paced site. `routes` are tried in
 * order, starting with the one that worked last. `parse` may reject an answer
 * by throwing (a proxy's own page, say), which moves on to the next route.
 */
export async function pacedGet(url, {
  routes = null,
  headers = {},
  timeoutMs = 30_000,
  urgent = false,
  parse = (text) => text,
} = {}) {
  await assertPublicUrl(url);
  const site = pacedSite(new URL(url).hostname);
  if (!site) throw new Error("Not a paced site");
  routes = routes || site.routes || [CF_WORKER, LOVABLE, DIRECT];
  const st = stateOf(site);
  const key = routes.join(" ");
  let at = Math.max(0, routes.indexOf(st.preferred.get(key)));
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
      st.wallStreak = 0;
      if (site.until) site.until = Date.now() + LEARNED.keepMs;
      recordFetch(route ? "proxy" : "direct");
      return out;
    } catch (e) {
      if (e?.addressNotAllowed) throw e;
      lastErr = e;
      if (e?.wall) {
        // A block on the route that works is about speed: wait, and use the
        // same route again. Others may be shut for good, so they only get a
        // turn when waiting did not help.
        const working = st.preferred.get(key);
        if (working === undefined && walls + 1 < routes.length) {
          walls++;
          continue;
        }
        if (route === working || working === undefined) rest(site, st);
        walls++;
        failures = 0;
        if (working !== undefined && (route !== working || walls < 3)) at = routes.indexOf(working);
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
    // Keep the learned pacing: forgetting it (and banning re-learning as
    // "hopeless") sent the next request back at full speed into the same
    // wall. The site is still paced when the job retries.
    if (site.until) site.until = Date.now() + LEARNED.keepMs;
    throw Object.assign(
      new Error("Site is blocked by anti-bot protection (Cloudflare challenge) on all routes"),
      { blocked: true }
    );
  }
  throw notFound || lastErr;
}
