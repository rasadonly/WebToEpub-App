// Fetch plumbing: proxy/peer/stealth ladder, politeness/anti-bot wall state.
// Moved verbatim from fetcher.js (Step 7, pure move; only proxyMap path adjusted).
import fs from "node:fs";
import { recordFetch } from "../telemetry.js";
import { firecrawlHost } from "../firecrawlSession.js";
import { assertPublicUrl, guardedFetch } from "./guard.js";
import { learnPace, noteAnswer, pacedGet, pacedSite } from "./paced.js";

export const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36";

export const DEFAULT_HEADERS = {
  "User-Agent": UA,
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

// Ordered by measured success/speed: the self-hosted CF Worker opened the most
// sites (NovelFull, FreeWebNovel, NovelFire, NovGo...) and is fastest.
export const PROXIES = [
  "", // direct
  "https://epub-cors-proxy.telegram-cf-proxy.workers.dev/api/proxy?url=",
  "https://loveable-proxy-forwebtoepub.lovable.app/api/proxy?url=",
  "https://api.codetabs.com/v1/proxy?quest=",
  "https://corsproxy.io/?url=",
];

const ENCODED_SUFFIXES = ["?url=", "?quest=", "&url="];

export function buildUrl(base, target) {
  if (!base) return target;
  return ENCODED_SUFFIXES.some((s) => base.endsWith(s))
    ? base + encodeURIComponent(target)
    : base + target;
}

/* ------------------------------------------------------------------ *
 * Politeness layer — the top failure cause in the logs is HTTP 429/403
 * (rate limiting / bot blocking), not broken selectors. We therefore:
 *   1. serialise requests per host with a minimum gap between them,
 *   2. retry 429/403/503 with exponential backoff (honouring Retry-After),
 *   3. rotate User-Agents and send a same-origin Referer,
 *   4. only *temporarily* mark a host as direct-blocked (was permanent).
 * ------------------------------------------------------------------ */

const UA_POOL = [
  UA,
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
];

/** Hosts that rate-limit aggressively → bigger gap between hits. */
const HOST_THROTTLE = [
  [/snowytranslations\.com$/i, 2000],
  [/freewebnovel\.com$/i, 2500],
  [/novelfull(l)?\.(net|com)$/i, 1800],
  [/(^|\.)(all-?novelfull|allnovelfull|allnovelnext|allnovelbook|allnovel)\.(com|net|org)$/i, 1800],
  [/novelfullbook\.com$/i, 1800],
  [/novelfire\.net$/i, 1500],
  [/scribblehub\.com$/i, 1500],
  [/(novelgo\.id|novgo\.net)$/i, 1500],
  [/novelcodex\.com$/i, 1200],
  [/novel-?next\.(com|net)$/i, 1200],
  [/novel-?bin\.(com|net)$/i, 1200],
  [/(novelmax\.net|novelgate\.net|novelhulk\.net)$/i, 1200],
  [/fanfiction\.net$/i, 2000],
  [/(akknovel\.com|readlightnovel\.me)$/i, 1500],
  // 2026-12-09: shanghaifantasy.com walls the shared proxy IPs with its
  // Turnstile rate-limit page ("You're browsing very quickly") once the
  // request rate gets high — pool 2 was still fast enough to trip it
  // (3 jobs failed 2026-12-09). trxs.cc failed 25/25 at pool 16 the
  // same day. Both get a 2 s gap to keep the rate down.
  [/shanghaifantasy\.com$/i, 2000],
  [/trxs\.cc$/i, 2000],
];

const DEFAULT_GAP_MS = 250;

function baseGapFor(host) {
  for (const [re, ms] of HOST_THROTTLE) if (re.test(host)) return ms;
  return DEFAULT_GAP_MS;
}

// Adaptive per-host wall state (2026-12-21): a host that walls our direct
// route gets an escalating cooldown (direct route skipped, gap multiplied)
// so parallel jobs stop re-tripping the wall; a direct success resets it.
// Hosts that never wall keep the base gap and full speed — successful sites
// are never slowed.
const hostWall = new Map(); // host -> { streak, cooldownUntil }

function gapFor(host) {
  const st = hostWall.get(host);
  const mult = st ? Math.min(16, 2 ** st.streak) : 1;
  return baseGapFor(host) * mult;
}

function noteWall(host, retryAfterSec = 0) {
  const st = hostWall.get(host) || { streak: 0, cooldownUntil: 0, lastProbeAt: 0 };
  st.streak = Math.min(st.streak + 1, 4);
  const backoff = Math.min(300_000, 60_000 * 2 ** (st.streak - 1));
  const ra = retryAfterSec > 0 ? Math.min(retryAfterSec, 600) * 1000 : 0;
  st.cooldownUntil = Date.now() + Math.max(backoff, ra);
  hostWall.set(host, st);
}

function noteDirectSuccess(host) {
  hostWall.delete(host);
}

// Half-open probe: Cloudflare rate walls release after a while, but while
// a host sits in cooldown the direct route is skipped entirely, so we
// would keep burning Firecrawl credits long after the wall lifted. Allow
// one direct probe per minute during cooldown; a success resets the wall
// state (noteDirectSuccess) and regular scraping resumes mid-job, chapter
// by chapter — completed chapters are never refetched.
function directProbeAllowed(host) {
  const st = hostWall.get(host);
  if (!st || st.cooldownUntil <= Date.now()) return true;
  if (Date.now() - (st.lastProbeAt || 0) < 60_000) return false;
  st.lastProbeAt = Date.now();
  return true;
}

// Cookie jar for the direct route: sites that set session/unlock cookies
// (e.g. ShanghaiFantasy's reading unlock) stop re-challenging every chapter
// when the cookie rides along. Per host, in memory only.
const cookieJar = new Map(); // host -> Map(name -> value)

export function jarCookieHeader(host) {
  const jar = cookieJar.get(host);
  if (!jar || !jar.size) return "";
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

export function jarStore(host, response) {
  try {
    const setCookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    if (!setCookies.length) return;
    let jar = cookieJar.get(host);
    if (!jar) { jar = new Map(); cookieJar.set(host, jar); }
    for (const sc of setCookies) {
      const pair = String(sc).split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    if (jar.size > 40) {
      for (const k of [...jar.keys()].slice(0, jar.size - 40)) jar.delete(k);
    }
  } catch { /* jar is best-effort */ }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Per-host lanes: several requests to one host run in parallel, with starts
// spaced by gap/lanes, so rate-limited sites still get paced but chapters are
// no longer fetched strictly one by one.
const hostLanes = new Map();
const HOST_LANES = Number(process.env.HOST_LANES || 10);

export function throttle(host) {
  const gap = gapFor(host);
  let st = hostLanes.get(host);
  if (!st) { st = { active: 0, waiters: [], nextStart: 0 }; hostLanes.set(host, st); }
  const spacing = Math.ceil(gap / HOST_LANES);
  const acquire = () => {
    st.active++;
    const now = Date.now();
    const wait = Math.max(0, st.nextStart - now);
    st.nextStart = Math.max(now, st.nextStart) + spacing;
    let released = false;
    return sleep(wait).then(() => ({
      done: () => {
        if (released) return;
        released = true;
        st.active--;
        const w = st.waiters.shift();
        if (w) w();
      },
    }));
  };
  if (st.active < HOST_LANES) return acquire();
  return new Promise((r) => st.waiters.push(r)).then(acquire);
}

// Direct-route cooldown, driven by the adaptive wall state above: add()
// records a wall (escalating cooldown + wider gap), delete() records a
// direct success and restores full speed.
export const blockedHosts = {
  has: (h) => (hostWall.get(h)?.cooldownUntil || 0) > Date.now(),
  add: (h, retryAfterSec = 0) => noteWall(h, retryAfterSec),
  delete: (h) => noteDirectSuccess(h),
};

// Peer backends (our own second egress, e.g. the Altare shadow): when the
// direct route is walled, a peer fetches the page from its own IP before we
// fall to public proxies. Authenticated server-to-server; the peer answers
// /api/peer/fetch and never re-enters the peer route itself (hop guard).
const PEER_FETCH_URLS = (process.env.PEER_FETCH_URLS || "")
  .split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
const PEER_FETCH_TOKEN = (process.env.PEER_FETCH_TOKEN || "").trim();

const peerFailCache = new Map(); // host -> until ms (peer bounce guard)
async function peerFetchHtml(url, onlyBase = null) {
  let host = "";
  try { host = new URL(url).hostname; } catch { /* ignore */ }
  if (host && (peerFailCache.get(host) || 0) > Date.now()) return null;
  let anyOk = false;
  for (const base of (onlyBase ? [onlyBase] : PEER_FETCH_URLS)) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const r = await fetch(`${base}/api/peer/fetch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-peer-token": PEER_FETCH_TOKEN,
          // Browser-shaped headers: the Altare edge (Cloudflare) 1010-blocks
          // bare API clients on POSTs (verified 2026-12-21).
          "User-Agent": UA,
          Accept: "application/json",
        },
        body: JSON.stringify({ url }),
        signal: ctrl.signal,
      });
      if (r.ok) {
        const j = await r.json().catch(() => null);
        if (j && typeof j.html === "string" && j.html) { anyOk = true; return j.html; }
      }
    } catch { /* peer down — next route */ } finally {
      clearTimeout(timer);
    }
  }
  if (host && !anyOk) {
    if (peerFailCache.size > 2000) peerFailCache.clear();
    peerFailCache.set(host, Date.now() + 5 * 60 * 1000);
  }
  return null;
}

/**
 * Text fetch through the peer backends (their full route ladder), for
 * parsers whose own direct fetch has no ladder — e.g. SnoutAndCo's
 * bounded JSON/.txt fetch, which Heroku's egress cannot reach while a
 * peer's can (2 Jan 2027). Returns the body text, or null when no
 * peers are configured or every peer failed; never throws, so the
 * caller keeps its own honest error. Bounded by peerFetchHtml's
 * per-peer timeout.
 */
export async function peerFetchText(url) {
  if (!PEER_FETCH_URLS.length) return null;
  return peerFetchHtml(url);
}

/** HTML fetch for the peer endpoint: full route ladder minus peer routes. */
export async function peerFetchHtmlLocal(url) {
  const r = await httpGet(url, {}, 20000, { peerHop: true });
  return r.text();
}

// POST variant for the peer endpoint and the POST proxy fallback: browser-
// shaped headers, cookie jar, challenge detection. Direct route only (the
// public proxies do not forward POST bodies reliably), throttled like GETs.
export async function httpPostText(url, body, contentType = "application/x-www-form-urlencoded") {
  const parsed = new URL(url);
  const host = parsed.hostname;
  // Honour cooldown: POSTing into a wall re-notes it and starves the
  // half-open probe recovery. Caller falls back to peer/proxy routes.
  if (blockedHosts.has(host) && !directProbeAllowed(host)) {
    const e = new Error("Cloudflare challenge (host in cooldown)");
    e.blocked = true;
    throw e;
  }
  const lease = blockedHosts.has(host) ? { done() {} } : await throttle(host);
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const headers = {
        ...DEFAULT_HEADERS,
        "User-Agent": UA_POOL[0],
        "Content-Type": contentType,
        Referer: parsed.origin + "/",
        "Upgrade-Insecure-Requests": "1",
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-User": "?1",
      };
      const jar = jarCookieHeader(host);
      if (jar) headers["Cookie"] = jar;
      const r = await guardedFetch(url, { method: "POST", headers, body, signal: ctrl.signal });
      jarStore(host, r);
      const { text } = await decodeBodyText(r);
      if (looksLikeChallenge(text)) {
        blockedHosts.add(host);
        const e = new Error("Cloudflare challenge");
        e.blocked = true;
        throw e;
      }
      if (!r.ok) {
        if (r.status === 403 || r.status === 401 || r.status === 429) blockedHosts.add(host);
        const e = new Error(`HTTP ${r.status}`);
        e.status = r.status;
        throw e;
      }
      blockedHosts.delete(host);
      return text;
    } finally {
      clearTimeout(timer);
    }
  } finally {
    lease.done();
  }
}

/**
 * Seed this instance's cookie jar with a warm-up GET (EmpireCMS/Jieqi
 * search POSTs are only honoured when the session cookie from the search
 * page rides along — a cold POST returns "No relevant content"). Used by
 * the peer endpoint so a backup peer can run warmed POST searches, not
 * just the Altare proxy fallback. Best-effort: never throws.
 */
export async function warmJar(url) {
  try {
    const host = new URL(url).hostname;
    if (blockedHosts.has(host)) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const r = await guardedFetch(url, {
        headers: { ...DEFAULT_HEADERS, "User-Agent": UA_POOL[0], Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
        signal: ctrl.signal,
      });
      jarStore(host, r);
      await r.arrayBuffer().catch(() => {});
    } finally {
      clearTimeout(timer);
    }
  } catch { /* warm-up is best-effort */ }
}

/** POST through peer backends (their httpPostText ladder). Returns HTML or null. */
export async function peerPostHtml(url, body, contentType, warmup) {
  for (const base of PEER_FETCH_URLS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    try {
      const r = await fetch(`${base}/api/peer/fetch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-peer-token": PEER_FETCH_TOKEN,
          "User-Agent": UA,
          Accept: "application/json",
        },
        body: JSON.stringify({ url, method: "POST", body: String(body ?? ""), contentType, ...(warmup ? { warmup: String(warmup) } : {}) }),
        signal: ctrl.signal,
      });
      if (r.ok) {
        const j = await r.json().catch(() => null);
        if (j && typeof j.html === "string" && j.html) return j.html;
      }
    } catch { /* peer down — next route */ } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

const RETRY_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

/**
 * Hosts sitting behind a Cloudflare "Just a moment…" interstitial. A plain
 * server fetch always gets the challenge page, so we go through the rendering
 * proxies first (they solve it) and only try direct as a last resort.
 */
const CF_PROTECTED = [
  /(^|\.)zenithtls\.com$/i,
  // cherrymist.cafe HTML pages are directly accessible — no CF interstitial
  /(^|\.)novgo\.(net|com)$/i,
  /(^|\.)novelgo\.id$/i,
  /(^|\.)novelfire\.(net|com|io)$/i,
  /(^|\.)novelbuddy\.(com|io)$/i,
  /(^|\.)hako\.vn$/i,
  /(^|\.)docln\.(net|sbs)$/i,
  // Next.js app that renders chapter text client-side
  /(^|\.)readthedrama\.com$/i,
  // Ridi 403s / Cloudflare-challenges direct requests from datacenter IPs
  // on every host (series pages, GraphQL API, viewer) — proxies first.
  /(^|\.)ridibooks\.com$/i,
  // NovelPing's /ajax/ endpoints (chapter-archive, search-novel) do not
  // answer the Heroku datacenter IP (novel pages load fine direct, but
  // the AJAX calls come back empty — production TOC + search returned 0
  // while the same calls work locally). The CF Worker proxy returns the
  // archive in ~1.4 s — proxies first. (2026-11-14, Heroku v132.)
  /(^|\.)novelping\.com$/i,
  // WuxiaDreams is CF-fronted and does not block the VM's IP, but the
  // Heroku datacenter IP gets a CF challenge page (no chapter links) —
  // production TOC returned 0 chapters from the dedicated parser and
  // fell back to the generic parser (100 chapters, page 1 only), while
  // the same calls work locally. Proxies first. (2026-11-24, Heroku v149.)
  /(^|\.)wuxiadreams\.com$/i,
  // Readhive answers the VM and Northflank in ~3 s, but the Heroku
  // egress route ladder took ~90 s for one TOC and lost chapter 11.3
  // of series/125300 to proxy failures (30 Dec 2026) — peer/proxies
  // first, direct last.
  /(^|\.)readhive\.org$/i,
];

// The other public proxies are closed or change the page.
const PACED_ROUTES = new Set(["", PROXIES[1], PROXIES[2]]);

function isCfProtected(host) {
  return CF_PROTECTED.some((re) => re.test(host));
}

// Per-site probe results: host -> helpers that opened it, fastest first.
// Regenerate by re-running the probe; unknown hosts use the default order.
const PROXY_MAP = JSON.parse(
  fs.readFileSync(new URL("../proxyMap.json", import.meta.url), "utf8")
);
const PROBE_URLS = {
  direct: "",
  cfworker: "https://epub-cors-proxy.telegram-cf-proxy.workers.dev/api/proxy?url=",
  lovable: "https://loveable-proxy-forwebtoepub.lovable.app/api/proxy?url=",
  codetabs: "https://api.codetabs.com/v1/proxy?quest=",
  corsproxy: "https://corsproxy.io/?url=",
  corslol: "https://api.cors.lol/?url=",
  allorigins: "https://api.allorigins.win/raw?url=",
};

function proxyOrderFor(host) {
  const base = isCfProtected(host) ? [...PROXIES.filter(Boolean), ""] : PROXIES;
  const pref = (PROXY_MAP[host.replace(/^www\./, "")] || [])
    .map((n) => PROBE_URLS[n])
    .filter((u) => u !== undefined);
  if (!pref.length) return base;
  return [...new Set([...pref, ...base])];
}

/** True when the HTML we got back is a Cloudflare/bot interstitial, not content. */
export function looksLikeChallenge(text) {
  const head = String(text || "").slice(0, 5000);
  return (
    /<title>\s*Just a moment/i.test(head) ||
    // 2026-12-29: ranovel.com serves a "One moment, please..." reload
    // interstitial (HTTP 200) to datacenter IPs. Undetected, it parsed as
    // empty content and chapter fetches retried until the idle watchdog
    // killed the job as "Stalled" at 1/273.
    /<title>\s*One moment, please/i.test(head) ||
    // Cloudflare block pages ("Attention Required! | Cloudflare" / "Sorry,
    // you have been blocked") can be returned with HTTP 200 by rewriting
    // proxies — they must be treated as a block, not as page content.
    /<title>\s*Attention Required/i.test(head) ||
    /Sorry, you have been blocked|Why have I been blocked/i.test(head) ||
    /cf-browser-verification|challenge-platform|cf_chl_opt|Checking your browser before/i.test(head) ||
    /Enable JavaScript and cookies to continue/i.test(head) ||
    // 2026-12-09: shanghaifantasy.com serves its own rate-limit wall as a
    // Cloudflare Turnstile page ("You're browsing very quickly", POSTs the
    // token to /wp-json/fiction/v1/rl-unlock). A rewriting proxy can hand
    // it back with HTTP 200, so it must be recognised as a block, not as
    // chapter content (the old code returned it as a "successful" fetch
    // and the parser then found nothing → "Chapter content appears to be
    // empty").
    /turnstile|rl-unlock|browsing very quickly/i.test(head) ||
    // Cloudflare's rate-limit wall (Error 1015, seen on novgo.net
    // 2026-12-28): anchored on "Error" so a chapter numbered 1015 in a
    // title is not mistaken for the wall.
    /Error\s*1015|you are being rate limited/i.test(head)
  );
}

/* ------------------------------------------------------------------ *
 * Stealth routes — curl_cffi (real Chrome TLS fingerprint), cloudscraper
 * and Tor. The Hugging Face image runs these locally as a Python sidecar;
 * Heroku (Node-only dyno) borrows the same capability over HTTP from the
 * Hugging Face Space, so both backends can beat Cloudflare.
 * ------------------------------------------------------------------ */

const LOCAL_STEALTH = (process.env.STEALTH_URL || "http://127.0.0.1:8191").replace(/\/$/, "");
const REMOTE_STEALTH = (process.env.REMOTE_STEALTH_URL || "").replace(/\/$/, "");

const STEALTH_ROUTES = [
  LOCAL_STEALTH ? `${LOCAL_STEALTH}/fetch?url=` : "",
  REMOTE_STEALTH ? `${REMOTE_STEALTH}?url=` : "",
].filter(Boolean);

let localStealthOk = true;

function isInvalidStealthBody(text) {
  if (!text) return true;
  const head = text.slice(0, 5000).toLowerCase();
  return (
    head.includes("hugging face") ||
    head.includes("huggingface_logo") ||
    head.includes("preparing space") ||
    looksLikeChallenge(text)
  );
}

/** Fetches through the stealth chain. Returns the HTML, or null if unavailable. */
export async function stealthGet(url, timeoutMs = 45000, tor = "auto") {
  for (const base of STEALTH_ROUTES) {
    const isLocal = LOCAL_STEALTH && base.startsWith(LOCAL_STEALTH);
    if (isLocal && !localStealthOk) continue;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs + 5000);
    try {
      const sep = base.includes("?") ? "&" : "?";
      const r = await fetch(
        `${base}${encodeURIComponent(url)}${sep}tor=${tor}&timeout=${Math.round(timeoutMs / 1000)}`,
        { signal: ctrl.signal }
      );
      if (r.ok) {
        const text = await r.text();
        if (text && !isInvalidStealthBody(text)) return text;
      }
    } catch {
      if (isLocal) localStealthOk = false; // sidecar not running here
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export function stealthAvailable() {
  return STEALTH_ROUTES.length > 0 && (localStealthOk || Boolean(REMOTE_STEALTH));
}

// Inkitt session cookie lives in env only (audit 22 Dec 2026: it was
// hardcoded in the public repo and leaked to public proxies). Unset =
// anonymous Inkitt parsing.
const INKITT_COOKIE = (process.env.INKITT_COOKIE || "").trim();

// Many Chinese/Japanese/Korean sites declare their charset only in a <meta>
// tag (or not at all in the header); fetch's text() then defaults to UTF-8
// and GBK/Big5/Shift_JIS pages come back as mojibake. Decode the raw bytes
// with the declared charset instead (header first, then meta sniffing).
export async function decodeBodyText(r) {
  const MAX_BODY = 12 * 1024 * 1024;
  let buf;
  if (r.body && typeof r.body.getReader === "function") {
    const reader = r.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_BODY) { try { await reader.cancel(); } catch { /* ignore */ } break; }
      chunks.push(value);
    }
    buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    buf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  } else {
    buf = await r.arrayBuffer();
    if (buf.byteLength > MAX_BODY) buf = buf.slice(0, MAX_BODY);
  }
  const ct = r.headers.get("content-type") || "";
  const headerCs = ct.match(/charset=([\w-]+)/i)?.[1];
  const head = new TextDecoder("latin1").decode(buf.slice(0, 2048));
  const metaCs = head.match(/<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i)?.[1];
  const declaredCs = metaCs || headerCs;
  const decode = (cs) => { try { return new TextDecoder(cs).decode(buf); } catch { return null; } };
  // U+FFFD marks a lossy decode; the literal sequence 锟斤拷 is what a
  // second wrong decode (of already-corrupted UTF-8) produces — both count.
  const badness = (s) => (s.match(/\uFFFD/g) || []).length + 3 * (s.match(/\u951F\u65A4\u62F7/g) || []).length;
  let text = decode(headerCs || metaCs || "utf-8");
  if (text == null) text = new TextDecoder("utf-8").decode(buf);
  // Proxies sometimes label GBK bytes as utf-8; if that produced replacement
  // characters and the page itself declares another charset, trust the page.
  if (metaCs && headerCs && metaCs.toLowerCase() !== headerCs.toLowerCase() && badness(text) > 0) {
    const alt = decode(metaCs);
    if (alt != null && badness(alt) < badness(text)) text = alt;
  }
  return { text, declared: declaredCs && !/^utf-?8$/i.test(declaredCs) ? declaredCs : null, bad: badness(text) };
}

export async function httpGet(url, extra = {}, timeoutMs = 7000, opts = {}) {
  await assertPublicUrl(url); // covers the stealth and peer routes too
  const parsed = new URL(url);
  const host = parsed.hostname;
  const origin = parsed.origin;
  let lastErr = null;
  let uaIndex = 0;
  // Rendering proxies need much longer than a direct fetch.
  const effTimeout = isCfProtected(host) ? Math.max(timeoutMs, 45000) : timeoutMs;

  const htmlResponse = (text) =>
    new Response(text, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });

  // Sites that block fast callers have one shared allowance and wait a block
  // out; the retry sweeps below would only keep the block alive.
  const paced = async () => htmlResponse(await pacedGet(url, {
    headers: extra,
    timeoutMs: Math.max(timeoutMs, 15000),
    urgent: Boolean(opts.urgent),
  }));
  if (pacedSite(host)) return await paced();

  // Pacing only protects the site from *our* IP. When direct access is already
  // blocked every request goes through proxies, so don't serialize them —
  // that turned 100-page chapter lists (NovelFull) into 30s+ timeouts.
  const lease = ((blockedHosts.has(host) || isCfProtected(host)) && !/freewebnovel\.com$/i.test(host)) ? { done() {} } : await throttle(host);
  try {
    // Cloudflare-protected or currently-blocked hosts: stealth chain first.
    if (stealthAvailable() && (isCfProtected(host) || blockedHosts.has(host))) {
      const st = await stealthGet(url, effTimeout);
      if (st) { recordFetch("stealth"); return htmlResponse(st); }
    }
    let wallSweeps = 0;
    // 2026-12-09: any route serving a challenge page at all, even one
    // (see the rewrite before the final throw below).
    let sawChallenge = false;
    // Route ladder: direct first for healthy hosts (fast path unchanged),
    // then our peer backends (second egress), then public proxies. For
    // CF-protected hosts the peer goes first — its egress is ours and
    // unshared, unlike the public proxies' pooled IPs.
    const routes = [];
    const peerRoutes = (!opts.peerHop && PEER_FETCH_URLS.length)
      ? PEER_FETCH_URLS.map((base) => ({ kind: "peer", base }))
      : [];
    if (isCfProtected(host)) routes.push(...peerRoutes);
    for (const p of proxyOrderFor(host)) {
      routes.push({ kind: p === "" ? "direct" : "proxy", base: p });
      if (p === "" && !isCfProtected(host)) routes.push(...peerRoutes);
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      let responded = 0;
      let challenged = 0;
      for (const route of routes) {
        const proxy = route.base;
        if (route.kind === "direct" && blockedHosts.has(host) && !directProbeAllowed(host)) continue;
        if (route.kind === "peer") {
          const html = await peerFetchHtml(url, route.base);
          responded++;
          if (html) {
            if (looksLikeChallenge(html)) {
              challenged++;
              sawChallenge = true;
              lastErr = new Error("Cloudflare challenge");
              continue;
            }
            recordFetch("peer");
            return htmlResponse(html);
          }
          lastErr = new Error("Peer fetch failed");
          continue;
        }
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), effTimeout);
        try {
          const headers = {
            ...DEFAULT_HEADERS,
            "User-Agent": UA_POOL[uaIndex++ % UA_POOL.length],
            Referer: origin + "/",
            "Upgrade-Insecure-Requests": "1",
            "Sec-Fetch-Dest": "document",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Site": "same-origin",
            ...extra,
          };
          if ((host === "inkitt.com" || host.endsWith(".inkitt.com")) && !proxy && INKITT_COOKIE) {
            headers["Cookie"] = extra.Cookie || INKITT_COOKIE;
          } else if (!proxy && !headers["Cookie"]) {
            const jar = jarCookieHeader(host);
            if (jar) headers["Cookie"] = jar;
          }
          const r = await guardedFetch(buildUrl(proxy, url), {
            headers,
            signal: ctrl.signal,
          });
          responded++;
          if (!proxy) jarStore(host, r);
          if (r.ok) {
            const ct = r.headers.get("content-type") || "";
            if (/html|text\/plain/i.test(ct)) {
              const { text, declared, bad } = await decodeBodyText(r);
              // A transcoding proxy can "open" a GBK/Big5 page while
              // destroying its text (decoded as UTF-8 upstream, replacement
              // chars baked in). If the page declares a non-UTF-8 charset
              // and the body is full of replacement chars, this route is
              // lossy — fall through to the next one (direct decodes fine).
              if (declared && bad > 40) {
                lastErr = new Error("Lossy route (charset corruption)");
                continue;
              }
              if (looksLikeChallenge(text)) {
                challenged++;
                sawChallenge = true;
                if (!proxy) blockedHosts.add(host);
                lastErr = new Error("Cloudflare challenge");
                continue; // this route is blocked — try the next one
              }
              if (!proxy) blockedHosts.delete(host);
              noteAnswer(host);
              recordFetch(route.kind);
              return new Response(text, {
                status: 200,
                headers: { "content-type": "text/html; charset=utf-8" },
              });
            }
            if (!proxy) blockedHosts.delete(host);
            recordFetch(route.kind);
            return r;
          }
          if (!proxy && (r.status === 403 || r.status === 401 || r.status === 429)) {
            blockedHosts.add(host);
          }
          if (r.status === 401 || r.status === 403 || r.status === 429 || r.status === 502) {
            // Bot walls often serve the challenge page WITH the error status,
            // and some proxies report the origin's wall in their own words.
            // 2026-12-28: a plain 429 from any route is wall evidence by
            // itself (novgo.net's rate-limit wall carried no challenge
            // markers, so it never taught pacing and every sweep hammered
            // the wall again). Other statuses still need the markers.
            // Bare 401/403 with no markers is still a wall when every
            // route fails (indowebnovel.com 2 Jan 2027: plain HTTP 401,
            // blocked=false, so Firecrawl TOC fallback never fired).
            let wall = r.status === 429 || r.status === 401 || r.status === 403;
            try {
              const body = await r.text();
              if (looksLikeChallenge(body) || /blocked by anti-bot|anti-bot protection/i.test(body.slice(0, 5000))) {
                wall = true;
              }
            } catch {
              /* body unreadable — the status alone still counts for 429 */
            }
            if (wall) {
              challenged++;
              sawChallenge = true;
            }
          }
          lastErr = new Error(`HTTP ${r.status}`);
          lastErr.status = r.status;
          if (r.status === 429) {
            const ra = parseInt(r.headers.get("retry-after") || "", 10);
            if (Number.isFinite(ra) && ra > 0 && ra <= 30) await sleep(ra * 1000);
            if (!proxy && Number.isFinite(ra) && ra > 0) blockedHosts.add(host, ra);
          }
          if (!RETRY_STATUS.has(r.status) && r.status !== 403 && r.status !== 401) {
            // Direct 404 is authoritative. A proxy 404 may be the
            // proxy's own failure — try the next route; if every
            // route 404s, lastErr still surfaces as HTTP 404.
            if (r.status === 404 && !proxy) throw lastErr;
          }
        } catch (e) {
          if (e?.addressNotAllowed) throw e;
          if (e?.status === 404 && !proxy) throw e;
          if (!proxy) blockedHosts.add(host);
          lastErr = e;
        } finally {
          clearTimeout(timer);
        }
      }
      // Bot-wall evidence (e.g. NovelHall from datacenter IPs): if two sweeps
      // in a row each saw 2+ routes serve a challenge page — or a single
      // sweep saw 4+ — more retries will not get through. Fail fast with a
      // clear error instead of churning through every fallback for minutes.
      // A site that answered a moment ago blocks our speed, not us: go on at
      // a pace it accepts. Firecrawl's own sites have their route for this.
      // Direct is dead weight for a CF-protected host (the interstitial
      // always answers there), so paced retries only use the proxies
      // that can actually open it.
      const pacedRoutes = proxyOrderFor(host).filter(
        (p) => PACED_ROUTES.has(p) && (p !== "" || !isCfProtected(host))
      );
      if (challenged && !firecrawlHost(host) && learnPace(host, pacedRoutes)) return await paced();
      if (challenged >= 2) wallSweeps++;
      else wallSweeps = 0;
      if (wallSweeps >= 2 || challenged >= 4) {
        lastErr = new Error(
          "Site is blocked by anti-bot protection (Cloudflare challenge) on all routes"
        );
        lastErr.blocked = true;
        break;
      }
      // All proxies failed this round — back off before the next sweep.
      if (attempt < 2) await sleep(800 * Math.pow(2, attempt) + Math.random() * 400);
    }
    // Last resort: curl_cffi / cloudscraper / Tor.
    if (stealthAvailable()) {
      const st = await stealthGet(url, effTimeout, "1");
      if (st) { recordFetch("stealth"); return htmlResponse(st); }
    }
    // 2026-12-09: the fail-fast above needs 2+ challenged routes per
    // sweep, but a wall can show on a single route — e.g. only the CF
    // Worker is walled while Lovable answers a bare 429, or the clean
    // route is lossy (trxs.cc GBK). A live probe proved it: smartGetText
    // for a shanghaifantasy chapter threw plain "HTTP 401" (last proxy
    // in the last sweep) with blocked=false, so the job runner counted
    // the chapter failed and the wall-pause never fired. If ANY route
    // served a challenge page and every route failed, this is a bot
    // wall, not a random error — mark it blocked so the job pauses and
    // retries instead of dying.
    if (sawChallenge) {
      lastErr = new Error(
        "Site is blocked by anti-bot protection (Cloudflare challenge) on all routes"
      );
      lastErr.blocked = true;
    }
    throw lastErr || new Error("All fetch attempts failed");
  } finally {
    lease.done();
  }
}

export async function getText(url) {
  return (await httpGet(url)).text();
}

/** Smart fetch with proxy/route fallbacks (used by /api/proxy when blocked). */
export async function smartGetText(url, timeoutMs = 7000, deadlineMs = 17000, opts = {}) {
  let t;
  // On a paced site the wait for a turn counts too, so allow for it. Urgent
  // callers (search, chapter lists) go first and keep their own limit.
  // Escalating paced rests can take ~3 minutes to wait a long wall out.
  if (!opts.urgent && pacedSite(new URL(url).hostname)) deadlineMs = Math.max(deadlineMs, 240_000);
  const deadline = new Promise((_, rej) => { t = setTimeout(() => rej(new Error("deadline")), deadlineMs); });
  try {
    return await Promise.race([httpGet(url, {}, timeoutMs, opts).then((r) => r.text()), deadline]);
  } finally { clearTimeout(t); }
}

export async function getJson(url, timeoutMs) {
  return (await httpGet(url, { Accept: "application/json" }, timeoutMs)).json();
}

/** Bounded-concurrency map that preserves input order. */
// TOC pagination must not silently truncate: a failed page retried
// once, then the whole TOC fails honestly instead of shipping a
// partial book (audit round 4, 22 Dec 2026).
/** The error for a list or chapter that could only be read in part. Callers
 *  must pass it on: any fallback would hand the reader the short version. */
export function incompleteError(message, cause) {
  return Object.assign(new Error(`Incomplete ${message} — please try again`), cause?.blocked ? { blocked: true } : {});
}
export const isIncomplete = (e) => /^Incomplete /.test(e?.message || "");

export async function fetchPagesComplete(items, concurrency, fn, label = "chapter list") {
  let cause;
  const attempt = async (list) => mapPool(list, concurrency, async (it) => {
    try { return await fn(it); } catch (e) { cause = e; return ""; }
  });
  let htmls = await attempt(items);
  const failedIdx = htmls.map((h, i) => (h ? -1 : i)).filter((i) => i >= 0);
  if (failedIdx.length) {
    await new Promise((r) => setTimeout(r, 2000));
    const retried = await attempt(failedIdx.map((i) => items[i]));
    retried.forEach((h, k) => { if (h) htmls[failedIdx[k]] = h; });
    const still = htmls.filter((h) => !h).length;
    if (still) {
      throw incompleteError(`${label}: ${still} of ${items.length} pages could not be loaded`, cause);
    }
  }
  return htmls;
}

export async function retryTocPage(fn, collected, label = "chapter list") {
  try {
    return await fn();
  } catch (e) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      return await fn();
    } catch (cause) {
      if (collected > 0) {
        throw incompleteError(`${label}: a page could not be loaded after retry`, cause);
      }
      return null;
    }
  }
}

/**
 * The one paginated-TOC crawl (reader auto-adapt Phase 2, 1 Jan 2027).
 * New parsers use this instead of hand-rolling a page loop: the CI ban in
 * scripts/lib/live-reader.mjs rejects sequential TOC page loops.
 *
 *   tocPaginated({ ctx, host, firstItems, firstPage, totalPages,
 *                  loadPage(page) -> raw, collect(raw, page) -> items
 *                  | { items, rawCount?, hasMore? }, ... })
 *
 * - Known totalPages: remaining pages in `concurrency` lanes (8 default);
 *   a failed page is retried once, then the TOC fails incomplete — a
 *   partial list is never shipped. An empty page inside the stated total
 *   is likewise incomplete unless allowEmptyPages.
 * - Unknown total: speculative batches of `concurrency` pages, stopping
 *   at the first empty / short (pageSize) / hasMore:false page; pages
 *   speculatively fetched past the end are discarded, failures past the
 *   end ignored, failures before it are incomplete.
 * - Ordered emit: firstItems emit at once, then each page's items emit
 *   as the contiguous prefix completes, so the live reader opens on
 *   page 1 while the rest crawls. Callers whose pages are newest-first
 *   (final list reversed/sorted) pass no ctx — preview order must be
 *   reading order. The returned list is authoritative either way.
 * - Paced hosts (paced.js fixed or learned) are capped to 1 lane: their
 *   shared allowance already serialises, and bursts re-trip the wall.
 *   Healthy hosts keep full speed (21 Dec rule).
 */
export async function tocPaginated({
  ctx = null, host = "", label = "chapter list",
  firstItems = [], firstPage = 1, totalPages = null, maxPages = 1000,
  concurrency = 8, pageSize = null, allowEmptyPages = false,
  dedupe = true, retryDelayMs = 2000, retries = 1, firstHasMore = false, retryAfterWalk = false, loadPage, collect,
} = {}) {
  if (typeof loadPage !== "function" || typeof collect !== "function")
    throw new Error("tocPaginated needs loadPage and collect");
  const lanes = Math.max(1, pacedSite(host) ? 1 : concurrency);
  const seen = new Set();
  const out = [];
  const take = (items) => {
    const fresh = [];
    for (const item of items || []) {
      if (!item?.url) continue;
      if (dedupe && seen.has(item.url)) continue;
      seen.add(item.url);
      out.push(item);
      fresh.push(item);
    }
    return fresh;
  };
  const emit = (items, page) => {
    if (!items.length) return;
    try { ctx?.emit?.(items, { pagesDone: page, pagesTotal: totalPages || null }); } catch { /* preview only */ }
  };
  emit(take(firstItems), firstPage);
  if (totalPages !== null && totalPages > maxPages)
    throw incompleteError(`${label}: ${totalPages} pages is past the ${maxPages}-page cap`);

  const load = async (page) => {
    if (ctx?.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    try {
      const raw = await loadPage(page);
      if (raw === null || raw === undefined) throw new Error("empty page response");
      return { page, raw };
    } catch (cause) {
      if (cause?.name === "AbortError") throw cause;
      let last = cause;
      for (let attempt = 0; attempt < retries; attempt++) {
        if (retryDelayMs) await sleep(retryDelayMs);
        try {
          const raw = await loadPage(page);
          if (raw === null || raw === undefined) throw new Error("empty page response");
          return { page, raw };
        } catch (e) { last = e; }
      }
      return { page, error: last };
    }
  };
  const read = ({ page, raw, error }) => {
    if (error) return { page, error, items: [], rawCount: 0, hasMore: null };
    const got = collect(raw, page) || [];
    const items = Array.isArray(got) ? got : got.items || [];
    return {
      page, error: null, items,
      rawCount: Array.isArray(got) ? items.length : got.rawCount ?? items.length,
      hasMore: Array.isArray(got) ? null : got.hasMore ?? null,
    };
  };
  const isEnd = (r) => r.hasMore === false || r.rawCount === 0 || (pageSize && r.rawCount < pageSize);

  if (totalPages !== null) {
    const pages = [];
    for (let p = firstPage + 1; p <= totalPages; p++) pages.push(p);
    // Lanes fetch ahead; emit only the contiguous completed prefix.
    const done = new Map();
    let emitNext = firstPage + 1;
    const results = await mapPool(pages, lanes, async (page) => {
      const r = read(await load(page));
      done.set(page, r);
      while (done.has(emitNext)) {
        const cur = done.get(emitNext);
        if (!cur.error) emit(take(cur.items), emitNext);
        emitNext++;
      }
      return r;
    });
    let failed = results.filter((r) => r.error);
    if (failed.length && retryAfterWalk) {
      // Some hosts recover only after the rest of the walk (a busy page
      // that answers once later pages have loaded): one more pass.
      for (const f of failed) {
        const r = read(await load(f.page));
        if (!r.error) { results[results.indexOf(f)] = r; take(r.items); }
      }
      failed = results.filter((r) => r.error);
    }
    if (failed.length)
      throw incompleteError(`${label}: ${failed.length} of ${pages.length} pages could not be loaded`, failed[0].error);
    if (!allowEmptyPages) {
      const empty = results.filter((r) => r.rawCount === 0);
      if (empty.length)
        throw incompleteError(`${label}: page ${empty[0].page} came back empty (page ${empty[0].page} of ${totalPages})`);
    }
    return out;
  }

  // Unknown total: speculative batches until the end page shows itself.
  // A page that promised a next page (hasMore) makes an empty successor
  // incomplete, not the end (Syosetu linked-page rule).
  let promisedNext = firstHasMore;
  const deferredFailures = [];
  for (let start = firstPage + 1; start <= maxPages; start += lanes) {
    const pages = Array.from({ length: Math.min(lanes, maxPages - start + 1) }, (_, i) => start + i);
    const results = (await mapPool(pages, lanes, async (page) => read(await load(page))))
      .sort((a, b) => a.page - b.page);
    let ended = false;
    for (const r of results) {
      if (ended) break; // speculatively fetched past the end: discard
      if (r.error) {
        if (!retryAfterWalk)
          throw incompleteError(`${label}: page ${r.page} could not be loaded`, r.error);
        deferredFailures.push(r); // retried once the end page is known
        continue;
      }
      if (promisedNext && r.rawCount === 0)
        throw incompleteError(`${label}: page ${r.page} came back empty`);
      emit(take(r.items), r.page);
      promisedNext = r.hasMore === true;
      if (isEnd(r)) ended = true;
    }
    if (ended) {
      for (const f of deferredFailures) {
        const r = read(await load(f.page));
        if (r.error)
          throw incompleteError(`${label}: page ${f.page} could not be loaded`, r.error);
        take(r.items);
      }
      return out;
    }
  }
  throw incompleteError(`${label}: no end page within ${maxPages} pages`);
}

export async function mapPool(items, concurrency, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length || 1) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}
