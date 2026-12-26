// Server-side port of src/utils/localWorker.ts.
// Runs on Node, so it fetches sites DIRECTLY (no CORS proxy) — much faster.
// CORS proxies are kept only as a fallback when a site blocks the dyno IP.
import { parseHTML } from "linkedom";
import JSZip from "jszip";
import crypto from "node:crypto";
import fs from "node:fs";
import { aiContentSelectors, aiEnabled, aiFilterChapterLinks, aiTocSelectors } from "./aiParser.js";
import { firecrawlEnabled, firecrawlHost, firecrawlFetchHtml, firecrawlScrapeHtml } from "./firecrawlSession.js";
import { recordToc, recordTocAiFilter, recordContent, recordFetch } from "./telemetry.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36";

const DEFAULT_HEADERS = {
  "User-Agent": UA,
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

// Ordered by measured success/speed: the self-hosted CF Worker opened the most
// sites (NovelFull, FreeWebNovel, NovelFire, NovGo...) and is fastest.
const PROXIES = [
  "", // direct
  "https://epub-cors-proxy.telegram-cf-proxy.workers.dev/api/proxy?url=",
  "https://loveable-proxy-forwebtoepub.lovable.app/api/proxy?url=",
  "https://api.codetabs.com/v1/proxy?quest=",
  "https://corsproxy.io/?url=",
];

const ENCODED_SUFFIXES = ["?url=", "?quest=", "&url="];

function buildUrl(base, target) {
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Per-host lanes: several requests to one host run in parallel, with starts
// spaced by gap/lanes, so rate-limited sites still get paced but chapters are
// no longer fetched strictly one by one.
const hostLanes = new Map();
const HOST_LANES = Number(process.env.HOST_LANES || 10);

function throttle(host) {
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
const blockedHosts = {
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
      const r = await fetch(url, { method: "POST", headers, body, redirect: "follow", signal: ctrl.signal });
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
      const r = await fetch(url, {
        headers: { ...DEFAULT_HEADERS, "User-Agent": UA_POOL[0], Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
        redirect: "follow",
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
  // Direct fetch 403s from datacenter IPs (verified live 2026-12-05) —
  // the Lovable proxy serves the pages fine, so proxies go first.
  /(^|\.)novelphoenix\.com$/i,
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
];

function isCfProtected(host) {
  return CF_PROTECTED.some((re) => re.test(host));
}

// Per-site probe results: host -> helpers that opened it, fastest first.
// Regenerate by re-running the probe; unknown hosts use the default order.
const PROXY_MAP = JSON.parse(
  fs.readFileSync(new URL("./proxyMap.json", import.meta.url), "utf8")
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
function looksLikeChallenge(text) {
  const head = String(text || "").slice(0, 5000);
  return (
    /<title>\s*Just a moment/i.test(head) ||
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
    /turnstile|rl-unlock|browsing very quickly/i.test(head)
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

async function httpGet(url, extra = {}, timeoutMs = 7000, opts = {}) {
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
          const r = await fetch(buildUrl(proxy, url), {
            headers,
            signal: ctrl.signal,
            redirect: "follow",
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
            // 2026-12-09: 429 included — shanghaifantasy.com serves its
            // Turnstile rate-limit wall with 429, and a plain 429 without
            // challenge markers still does not count (looksLikeChallenge
            // is what increments).
            try {
              const body = await r.text();
              if (looksLikeChallenge(body) || /blocked by anti-bot|anti-bot protection/i.test(body.slice(0, 5000))) {
                challenged++;
                sawChallenge = true;
              }
            } catch {
              /* body unreadable — not evidence either way */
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

async function getText(url) {
  return (await httpGet(url)).text();
}

/** Smart fetch with proxy/route fallbacks (used by /api/proxy when blocked). */
export async function smartGetText(url, timeoutMs = 7000, deadlineMs = 17000) {
  let t;
  const deadline = new Promise((_, rej) => { t = setTimeout(() => rej(new Error("deadline")), deadlineMs); });
  try {
    return await Promise.race([httpGet(url, {}, timeoutMs).then((r) => r.text()), deadline]);
  } finally { clearTimeout(t); }
}

async function getJson(url, timeoutMs) {
  return (await httpGet(url, { Accept: "application/json" }, timeoutMs)).json();
}

export function parseHtml(html) {
  const doc = parseHTML(html).document;
  // linkedom preserves attribute case, but every selector in this codebase
  // queries lowercase names (a[href], getAttribute("href"), .class
  // selectors). Old-school pages written in UPPERCASE HTML (PageByPage
  // Books and friends) are otherwise completely invisible to the parser:
  // their anchors exist in the DOM yet a[href] matches none of them.
  // Lowercase every attribute name once, centrally, so all downstream
  // selectors work on every page regardless of the author's casing.
  for (const el of doc.querySelectorAll("*")) {
    for (const attr of [...el.attributes]) {
      const lower = attr.name.toLowerCase();
      if (lower !== attr.name) {
        el.setAttribute(lower, attr.value);
        el.removeAttribute(attr.name);
      }
    }
  }
  return doc;
}

export function unwrapProxyUrl(url) {
  if (!url) return url;
  if (url.includes("/api/proxy?url=") || url.includes("?url=")) {
    try {
      const match = url.match(/[?&]url=([^&]+)/);
      if (match) {
        // The proxy URL-encodes the target href, whose & arrives as
        // %26amp%3B (the original HTML had &amp;). One decode leaves a
        // literal "&amp;" which breaks query matching (e.g. chapter=);
        // normalise it to & here, centrally, for every parser.
        return decodeURIComponent(match[1]).replace(/&amp;/g, "&");
      }
    } catch {}
  }
  return url;
}

function absoluteUrl(base, rel) {
  try {
    return unwrapProxyUrl(new URL(rel, base).href);
  } catch {
    return unwrapProxyUrl(rel);
  }
}

function stripInside(root, selector) {
  root.querySelectorAll(selector).forEach((n) => n.remove());
}

/**
 * Fix bare & in href/src/action attribute values so EPUB's XML parser
 * doesn't throw "attributes construct error". Runs on every returned chunk.
 */
function sanitizeHtml(html) {
  if (!html) return "";
  // Replace & not already part of a named/numeric entity with &amp;
  // This handles href="?a=1&b=2" → href="?a=1&amp;b=2"
  return html.replace(
    /(<[^>]+?(?:href|src|action|data-url|data-href)\s*=\s*["'])([^"']*)(["'])/gi,
    (_, before, val, after) =>
      before + val.replace(/&(?![a-zA-Z#]\w{0,6};)/g, "&amp;") + after
  );
}

function splitSelectors(selectors) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of String(selectors || "")) {
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

function extractWithSelector(doc, selectors) {
  for (const sel of splitSelectors(selectors)) {
    // Largest match wins: first match is often a teaser/sidebar stub.
    let el = null;
    try {
      const all = [...doc.querySelectorAll(sel)];
      el = all.sort((a, b) => (b.textContent || "").length - (a.textContent || "").length)[0] || null;
    } catch { el = null; }
    if (el) {
      stripInside(el, "script, style, ins, iframe, .ad, .ads, .advertisement, a[href*='utm_source'], a[href^='mailto:'], [hidden], .noprint, .mw-editsection, sup.reference");
      // Hidden elements carry machine data (template JSON, microformats,
      // decoy text), never readable prose - drop them too.
      el.querySelectorAll("[style]").forEach((n) => {
        if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(n.getAttribute("style") || "")) n.remove();
      });
      return sanitizeHtml(el.innerHTML);
    }
  }
  return "";
}

/** Boilerplate strip (built 29 Nov 2026, shipped 22 Dec at his word):
 *  wide containers drag in nav/comments/share/toolbar and duplicate
 *  leading headings. Conservative: only known-junk selectors and
 *  exact boilerplate lines; never touches prose paragraphs. */
function cleanChapterContent(html) {
  if (!html || html.length < 200) return html;
  try {
    const doc = parseHtml(`<div id="_cc_root">${html}</div>`);
    const root = doc.querySelector("#_cc_root");
    if (!root) return html;
    stripInside(root, [
      "nav", "header", "footer", "form", "aside",
      "[class*='comment']", "[id*='comment']",
      "[class*='share']", "[class*='social']",
      "[class*='toolbar']", "[class*='breadcrumb']",
      "[class*='chapter-nav']", "[class*='chapternav']",
      "[class*='prev-next']", "[class*='pagination']",
      "[class*='related']", "[class*='recommend']",
      "[class*='advert']", "[id*='advert']",
    ].join(", "));
    const BOILER = /^(previous chapter|next chapter|table of contents|chapter list|home|report (this )?chapter|bookmark|add to library|read (more|online)|advertisement|ads by|please (enable|disable) (javascript|adblock).*|if you (find|see) any errors.*|tip:.*|you can use (left|right) arrow.*)$/i;
    root.querySelectorAll("p, div, span, li").forEach((el) => {
      if (el.children.length === 0) {
        const t = (el.textContent || "").trim();
        if (t && t.length < 120 && BOILER.test(t)) el.remove();
      }
    });
    // Duplicate leading headings (title shown twice).
    const heads = [...root.querySelectorAll("h1, h2, h3")];
    const seen = new Set();
    for (const h of heads) {
      const t = (h.textContent || "").trim().toLowerCase();
      if (t && seen.has(t)) h.remove();
      else if (t) seen.add(t);
    }
    // Unwrap leftover links (keep text).
    root.querySelectorAll("a").forEach((a) => {
      const parent = a.parentNode;
      if (!parent) return;
      while (a.firstChild) parent.insertBefore(a.firstChild, a);
      a.remove();
    });
    const out = root.innerHTML.replace(/<!--[\s\S]*?-->/g, "");
    // Safety: never lose a big chunk of prose to cleaning.
    const strip = (x) => x.replace(/<[^>]+>/g, "").trim().length;
    return strip(out) >= strip(html) * 0.7 ? out : html;
  } catch {
    return html;
  }
}

// ---------------- TOC parsers ----------------

async function tocFreeWebNovel(url) {
  let base = url.split("?")[0].replace(/\/$/, "");
  // FreeWebNovel restructured book URLs from /{slug}.html to /novel/{slug};
  // the old .html URLs now 404. Rewrite so saved/old links keep working.
  base = base.replace(/^(https?:\/\/[^/]+\/)([a-z0-9-]+)\.html$/i, "$1novel/$2");
  const html = await getText(base);
  const doc = parseHtml(html);
  const out = [];

  const collect = (d) => {
    d.querySelectorAll("#idData li > a").forEach((a) => {
      const href = a.getAttribute("href");
      if (href) {
        out.push({
          url: absoluteUrl(base, href),
          title: (a.textContent || "").trim() || a.getAttribute("title") || "",
        });
      }
    });
  };

  collect(doc);

  const options = doc.querySelectorAll("#indexselect option");
  const totalPage = options.length || 1;

  const pages = [];
  for (let p = 2; p <= Math.min(totalPage, 400); p++) {
    pages.push(`${base}?page=${p}`);
  }

  const htmls = await fetchPagesComplete(pages, 8, (pageUrl) => getText(pageUrl));

  htmls.forEach((h) => {
    if (h) collect(parseHtml(h));
  });

  return out;
}

// ---- JadeScrolls (jadescrolls.com) ----
// The site is a Next.js app: its pages are empty shells and the chapter data
// loads client-side from a public JSON API (api.jadescrolls.com/api), so
// there is nothing to scrape in the HTML. The API is open for reads.
const JADESCROLLS_API = "https://api.jadescrolls.com/api";
const jadescrollsNovelIds = new Map();

async function jadescrollsGet(path) {
  const res = await fetch(`${JADESCROLLS_API}${path}`, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`JadeScrolls API HTTP ${res.status} for ${path}`);
  return res.json();
}

async function jadescrollsNovel(slug) {
  const novel = await jadescrollsGet(
    `/novels?slug=${encodeURIComponent(slug)}`
  );
  if (!novel || !novel.id)
    throw new Error(`JadeScrolls: novel not found for slug "${slug}"`);
  jadescrollsNovelIds.set(slug, novel.id);
  return novel;
}

async function tocJadeScrolls(url) {
  const slug = new URL(url).pathname.split("/").filter(Boolean)[1];
  if (!slug)
    throw new Error("JadeScrolls: could not read the novel slug from the URL");
  const novel = await jadescrollsNovel(slug);
  const items = [];
  let page = 1;
  let totalPages = 1;
  do {
    const data = await jadescrollsGet(
      `/novels-chapter/${novel.id}/chapters/list?page=${page}&limit=1000`
    );
    for (const ch of data.data || []) {
      if (ch.status && ch.status !== "PUBLISHED") continue;
      if (!ch.slug) continue;
      items.push({
        url: `https://jadescrolls.com/novel/${slug}/${ch.slug}`,
        title: ch.title || `Chapter ${ch.chapter_number}`,
        _num:
          typeof ch.chapter_number === "number"
            ? ch.chapter_number
            : Number.MAX_SAFE_INTEGER,
      });
    }
    totalPages = (data.meta && data.meta.total_pages) || 1;
    page += 1;
  } while (page <= totalPages);
  // The API returns newest first; the converter expects reading order.
  items.sort((a, b) => a._num - b._num);
  if (!items.length)
    throw new Error("JadeScrolls: the site API returned no chapters");
  return items.map(({ url: u, title: t }) => ({ url: u, title: t }));
}

async function bodyJadeScrolls(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const novelSlug = parts[1];
  const chapterSlug = parts[2];
  if (!novelSlug || !chapterSlug)
    throw new Error("JadeScrolls: bad chapter URL");
  let novelId = jadescrollsNovelIds.get(novelSlug);
  if (!novelId) novelId = (await jadescrollsNovel(novelSlug)).id;
  const ch = await jadescrollsGet(
    `/novels-chapter/${novelId}/chapters/${encodeURIComponent(chapterSlug)}`
  );
  if (ch && ch.type === "PREMIUM")
    throw new Error(
      "This chapter is locked on JadeScrolls (premium — it needs coins or a subscription there). Only a short preview is public, so it cannot be converted."
    );
  const html = String((ch && ch.content) || "").trim();
  if (!html) throw new Error("JadeScrolls returned an empty chapter");
  // The content opens with a "<p>Chapter N</p>" echo of the title, followed by
  // empty spacer paragraphs — drop both; the EPUB adds its own heading.
  const cleaned = html.replace(
    /^<p>\s*Chapter\s+\d+\s*<\/p>\s*(<p>\s*(<br\s*\/?>)?\s*<\/p>\s*)*/i,
    ""
  );
  return cleaned || html;
}

// ---- Ridibooks (ridibooks.com) ----
// Ridi is a Next.js app. A series page (ridibooks.com/books/{seriesId})
// server-renders the book header and the first episodes into __NEXT_DATA__
// (the riGrid cells); the remaining episodes come from the site's public
// GraphQL API (api.ridibooks.com/graphql), paged 100 at a time. Chapter
// text comes from the web viewer: POST /api/web-viewer/generate returns
// signed spine files ({value: html}). Free episodes work anonymously;
// paid episodes answer INVALID_ACCESS and app-only titles answer
// BOOK_NOT_SUPPORTED_ON_WEB_VIEWER — both fail with a clear error.
const RIDI_GQL = "https://api.ridibooks.com/graphql";
const RIDI_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
// Ridi refuses direct requests from datacenter IPs (HTTP 403 on the web
// hosts, a Cloudflare challenge on the API host), so the series page is
// fetched through the shared httpGet proxy cascade and the JSON POSTs go
// through the proxy pool, the same reader-API pattern used elsewhere.
const RIDI_API_HEADERS = {
  "User-Agent": RIDI_UA,
  Accept: "application/json",
  // Apollo Server's CSRF guard: carried so the call passes even if a proxy
  // rewrites the Content-Type on the way.
  "Apollo-Require-Preflight": "true",
  "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
  "Sec-Fetch-Dest": "empty",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Site": "same-origin",
  "Sec-Ch-Ua": '"Chromium";v="126", "Google Chrome";v="126", "Not-A.Brand";v="99"',
  "Sec-Ch-Ua-Mobile": "?0",
  "Sec-Ch-Ua-Platform": '"Windows"',
};
const RIDI_EPISODE_QUERY = `query BookDetailHomeEpisodeBooksPagination($id: UUID!, $context: BookDetailHomeEpisodeBookListCellContext!) {
  riGrid { cells { bookDetailHome { episodeBookListCell(id: $id, context: $context) { cell {
    books { bookId title price { sellingPrice } }
    pagination { nextPage { order offset limit } }
    seriesId
  } } } } } }`;

// POST JSON to a Ridi endpoint through the proxy pool (direct first),
// remembering the route that last answered so a long conversion does not
// re-probe the blocked direct route for every chapter.
let ridiRoute = 0;
async function ridiPostJson(target, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  let lastErr = null;
  for (let n = 0; n < PROXIES.length; n++) {
    const idx = (ridiRoute + n) % PROXIES.length;
    const routeName =
      idx === 0 ? "direct" : new URL(PROXIES[idx]).hostname;
    const t0 = Date.now();
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 25000);
      let res;
      try {
        res = await fetch(buildUrl(PROXIES[idx], target), {
          method: "POST",
          headers: {
            ...RIDI_API_HEADERS,
            "Content-Type": "application/json",
            ...extraHeaders,
          },
          body,
          signal: ctrl.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      const text = await res.text();
      if (!res.ok) {
        console.log(
          `[ridi] route ${routeName} -> HTTP ${res.status} in ${Date.now() - t0}ms: ${text.slice(0, 120).replace(/\s+/g, " ")}`
        );
        lastErr = new Error(`Ridibooks HTTP ${res.status}`);
        continue;
      }
      if (looksLikeChallenge(text)) {
        console.log(
          `[ridi] route ${routeName} -> challenge page in ${Date.now() - t0}ms`
        );
        lastErr = new Error("Ridibooks: Cloudflare challenge");
        continue;
      }
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not JSON — try the next route */
      }
      if (!json) {
        console.log(
          `[ridi] route ${routeName} -> non-JSON in ${Date.now() - t0}ms: ${text.slice(0, 120).replace(/\s+/g, " ")}`
        );
        lastErr = new Error("Ridibooks: non-JSON response");
        continue;
      }
      console.log(
        `[ridi] route ${routeName} -> OK in ${Date.now() - t0}ms`
      );
      ridiRoute = idx;
      return json;
    } catch (e) {
      console.log(
        `[ridi] route ${routeName} -> threw in ${Date.now() - t0}ms: ${e.message}`
      );
      lastErr = e;
    }
  }
  throw lastErr || new Error("Ridibooks request failed on every route");
}

async function ridiGql(query, variables) {
  const json = await ridiPostJson(
    RIDI_GQL,
    { query, variables },
    { Origin: "https://ridibooks.com", Referer: "https://ridibooks.com/" }
  );
  if (json.errors && json.errors.length)
    throw new Error(
      `Ridibooks API: ${json.errors[0].message || "unknown error"}`
    );
  return json.data;
}

function ridiSeriesId(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const id = parts[0] === "books" ? parts[1] : null;
  if (!id || !/^\d+$/.test(id))
    throw new Error(
      "Ridibooks: could not read the book id from the URL — paste a series page like https://ridibooks.com/books/3302009326"
    );
  return id;
}

// Fetch the series page once and pull the SSR'd riGrid cells out of
// __NEXT_DATA__: the header (title / author / cover) and the episode-list
// cell (first episodes + the cell id the GraphQL pager needs).
async function ridiSeriesPage(seriesId) {
  const res = await httpGet(
    `https://ridibooks.com/books/${seriesId}`,
    {},
    25000
  );
  if (!res.ok) throw new Error(`Ridibooks: series page HTTP ${res.status}`);
  const html = await res.text();
  const m = html.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/
  );
  if (!m)
    throw new Error(
      "Ridibooks: the series page did not contain its data block (has the layout changed?)"
    );
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    throw new Error("Ridibooks: could not parse the series page data");
  }
  const cells =
    (data &&
      data.props &&
      data.props.pageProps &&
      data.props.pageProps.sectionProps &&
      data.props.pageProps.sectionProps.gridQuery &&
      data.props.pageProps.sectionProps.gridQuery.riGrid &&
      data.props.pageProps.sectionProps.gridQuery.riGrid.grid &&
      data.props.pageProps.sectionProps.gridQuery.riGrid.grid.cells) ||
    [];
  let header = null;
  let episodeCell = null;
  let episodeCellId = null;
  for (const c of cells) {
    if (c.type === "BookDetailHomeHeader")
      header = c.cell__BookDetailHomeHeader || null;
    if (c.type === "BookDetailHomeEpisodeBookList") {
      episodeCell = c.cell__BookDetailHomeEpisodeBookList || null;
      episodeCellId = c.id || null;
    }
  }
  return { header, episodeCell, episodeCellId, html };
}

// ---- Snowy Translations (snowytranslations.com) ----
// WordPress site. Each series page carries its own chapter index, but the
// wrapper differs by the series' age: a .gp-auto-toc list (newer series),
// a ul.gp-chapter-toc-list, or plain dated-post links inside .entry-content
// (older series). None of them match the generic parser's chapter-link
// scoring, which instead returned the sidebar's two most recent posts.
// Later chapters are listed with the teaser label "Read advanced chapters"
// (the posts themselves hold the full chapter), so those entries are
// numbered by their position in the list. Chapter posts embed the same
// dropdown, prev/next navigation, a members promo and ad blocks inside
// .entry-content, all of which the generic body extractor swallowed.
const SNOWY_POST_RE = /\/\d{4}\/\d{2}\/\d{2}\/[^/]+\/$/;

async function tocSnowyTranslations(url) {
  const doc = parseHtml(await getText(url));
  let anchors = [];
  for (const sel of [".gp-auto-toc", "ul.gp-chapter-toc-list", ".entry-content"]) {
    const root = doc.querySelector(sel);
    if (!root) continue;
    const found = [];
    root.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href") || "";
      if (SNOWY_POST_RE.test(href))
        found.push({
          href,
          text: (a.textContent || "").replace(/\s+/g, " ").trim(),
        });
    });
    if (found.length >= 3) {
      anchors = found;
      break;
    }
  }
  if (!anchors.length)
    throw new Error(
      "Snowy Translations: no chapter list found on this page — paste the series page URL (snowytranslations.com/series/...)"
    );
  const seen = new Set();
  const out = [];
  for (const { href, text } of anchors) {
    if (seen.has(href)) continue;
    if (/^(previous|next|show chapters)$/i.test(text)) continue;
    seen.add(href);
    const teaser = !text || /^read advanced chapters$/i.test(text);
    out.push({ url: href, title: teaser ? `Chapter ${out.length + 1}` : text });
  }
  return out;
}

async function bodySnowyTranslations(url) {
  const doc = parseHtml(await getText(url));
  const container = doc.querySelector(".entry-content");
  if (!container) return "";
  stripInside(
    container,
    ".gp-chapter-toc-container, .gp-chapter-navigation, .code-block, script, style, iframe, ins, form, button"
  );
  // The "Read advanced chapters" promo paragraph (a lone link to the
  // members site) can appear anywhere in the body.
  container.querySelectorAll("p").forEach((p) => {
    const text = (p.textContent || "").replace(/\s+/g, " ").trim();
    if (/^read advanced chapters$/i.test(text)) p.remove();
  });
  // Drop the chapter-title echo ("Chapter 165 She really liked it") when it
  // leads the body; the EPUB adds its own heading.
  const firstP = container.querySelector("p");
  if (firstP) {
    const text = (firstP.textContent || "").replace(/\s+/g, " ").trim();
    if (/^chapter\s+\d+(\.\d+)?\b/i.test(text) && text.length < 140)
      firstP.remove();
  }
  return sanitizeHtml(container.innerHTML);
}

async function tocNovelFire(url) {
  let base = url.replace(/\/$/, "");
  // NovelFire restructured book URLs from /novel/{slug} to /book/{slug};
  // the old /novel/ URLs now 404. Rewrite so saved/old links keep working.
  base = base.replace(/\/novel\//, "/book/");
  if (base.endsWith("/chapters")) base = base.slice(0, -"/chapters".length);
  const chaptersUrl = `${base}/chapters`;
  const firstHtml = await getText(chaptersUrl);

  const collect = (html) => {
    const items = [];
    parseHtml(html)
      .querySelectorAll(".chapter-list li a, #chapter-list li a")
      .forEach((a) => {
        const href = a.getAttribute("href");
        // Rendering proxies rewrite hrefs as ?url=<encoded target>, which
        // hides the "/chapter-" marker — test the unwrapped URL instead.
        const clean = href ? unwrapProxyUrl(href) : "";
        // Only include actual chapter URLs, not nav/latest links
        if (clean.includes('/chapter-')) {
          // Anchor text concatenates number + title + "x ago" update time;
          // the clean title lives on .chapter-title / the title attribute.
          const t =
            a.querySelector?.(".chapter-title")?.textContent?.trim() ||
            a.getAttribute("title") ||
            (a.textContent || "").trim();
          items.push({ url: absoluteUrl(chaptersUrl, clean), title: t });
        }
      });
    return items;
  };

  const firstBatch = collect(firstHtml);
  const chapsPerPage = firstBatch.length || 100;

  // Detect max page from pagination links
  const paginationPages = [...new Set([...firstHtml.matchAll(/chapters\?page=(\d+)/g)].map((m) => +m[1]))];
  const pageFromPagination = paginationPages.length ? Math.max(...paginationPages) : 1;

  // Fallback: use max="" attribute on chapter-number input to calculate total pages
  const maxChapMatch = firstHtml.match(/max="(\d+)"/);
  const totalChaps = maxChapMatch ? parseInt(maxChapMatch[1]) : 0;
  const pageFromTotal = totalChaps > 0 ? Math.ceil(totalChaps / chapsPerPage) : 1;

  const maxPage = Math.max(pageFromPagination, pageFromTotal);

  const results = [...firstBatch];
  if (maxPage > 1) {
    const pageNums = Array.from({ length: Math.min(maxPage, 400) - 1 }, (_, i) => i + 2);
    const htmls = await fetchPagesComplete(pageNums, 8, (p) => getText(`${chaptersUrl}?page=${p}`));
    htmls.forEach((h) => h && results.push(...collect(h)));
  }
  return results;
}

async function tocNovGo(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const novelId =
    doc.querySelector("[data-novel-id]")?.getAttribute("data-novel-id") ||
    html.match(/novelId["'\s:=]+["']?(\d+)/)?.[1];
  if (!novelId) throw new Error("NovGo: novelId not found");
  const origin = new URL(url).origin;
  const apiDoc = parseHtml(await getText(`${origin}/ajax-chapter-option?novelId=${novelId}`));
  const out = [];
  apiDoc.querySelectorAll("option[value]").forEach((opt) => {
    const val = opt.getAttribute("value");
    if (val) out.push({ url: absoluteUrl(origin, val), title: (opt.textContent || "").trim() });
  });
  return out;
}

async function novelBuddyTitleId(url) {
  // New-style: /titles/{id}-{slug} -> id is the part before the first '-'.
  // Old-style: /novel/{slug} -> resolve the slug through the API.
  const u = new URL(url);
  const parts = u.pathname.split("/").filter(Boolean);
  if (parts[0] === "titles" && parts[1]) return parts[1].split("-")[0];
  const slug = parts.includes("novel") ? parts[parts.indexOf("novel") + 1] : parts[parts.length - 1];
  // Primary: by-slug lookup. It 500s for some novels (e.g. god-of-tricksters,
  // verified 2026-11-25) and the fetcher's retry/proxy chain makes a failing
  // lookup take 80s+, far past the 24s TOC timeout — so race it against an
  // 8s cap and fall back to the search API on slowness or failure. The
  // search returns the exact-slug match's id in ~1s.
  let id = null;
  try {
    const bySlug = getJson(`https://api.novelbuddy.me/titles/by-slug/${slug}`).catch(() => null);
    const cap = new Promise((r) => setTimeout(() => r(null), 5000));
    const lookup = await Promise.race([bySlug, cap]);
    const newUrl = lookup?.data?.new_url || "";
    id = newUrl.split("/titles/")[1]?.split("-")[0] || null;
  } catch {
    /* fall through to the search fallback */
  }
  if (!id) {
    try {
      const res = await getJson(
        `https://api.novelbuddy.me/titles/search?q=${encodeURIComponent(slug)}&page=1&limit=5`
      );
      const items = res?.data?.items || [];
      const hit = items.find((n) => n?.slug === slug);
      if (hit?.id) id = hit.id;
    } catch {
      /* fall through to the error below */
    }
  }
  if (!id) throw new Error("NovelBuddy: title id not found for slug " + slug);
  return id;
}

async function tocNovelBuddy(url) {
  // The redesigned site (novelbuddy.me, /titles/{id}-{slug}) no longer embeds
  // __NEXT_DATA__, but its underlying API is unchanged — and the book page
  // itself is Cloudflare-walled for server fetches, so resolve through the
  // API first and only fall back to parsing the page.
  let apiUrl = "https://api.novelbuddy.me";
  let mangaId = null;
  try {
    mangaId = await novelBuddyTitleId(url);
  } catch {
    try {
      const doc = parseHtml(await getText(url));
      const nextData = doc.querySelector("script#__NEXT_DATA__");
      if (nextData?.textContent) {
        const pageProps = JSON.parse(nextData.textContent)?.props?.pageProps || {};
        apiUrl = pageProps?.siteConfig?.apiUrl || apiUrl;
        mangaId = pageProps?.manga?.id || pageProps?.item?.id || pageProps?.data?.id || null;
      }
    } catch {
      /* rethrow below */
    }
  }
  if (!mangaId) throw new Error("NovelBuddy: title id not found");
  const base = apiUrl.replace(/\/$/, "");
  // The chapters payload is large (god-of-tricksters: 511 KB / 2,132 ch,
  // ~11.5s) — the default 7s httpGet timeout aborts the direct fetch and
  // the proxies then fail with 401, so the TOC returns 0 chapters.
  const listJson = await getJson(`${base}/titles/${mangaId}/chapters`, 20000);
  const chaps = listJson?.data?.chapters || [];
  return chaps
    .slice()
    .reverse()
    .map((c, i) => ({
      url: `${base}/titles/${mangaId}/chapters/${c.id || c._id}`,
      title: c.name || c.title || `Chapter ${i + 1}`,
    }));
}

// --- Lightnovel Crawler (lncrawl.bitanon.dev): existing catalogue only.
// The instance is a hosted Lightnovel Crawler (FastAPI + React SPA), so
// TOC/chapters come from its REST API, not from HTML — the pages are
// client-side shells. Auth is HTTP Basic (email + password) from the
// Heroku config vars LNCRAWL_EMAIL / LNCRAWL_PASSWORD; the backend
// accepts Basic auth and it never expires (unlike the 7-day JWT).
// ONLY the existing catalogue (/api/novels) is used — the slow
// cross-source search job is never started. Chapter text comes from
// GET /api/chapter/{id}/read (plain prose or HTML, handled both ways).
const LNCRAWL_API = "https://lncrawl.bitanon.dev/api";

export function lncrawlAuthHeader() {
  const email = (process.env.LNCRAWL_EMAIL || "").trim();
  const password = (process.env.LNCRAWL_PASSWORD || "").trim();
  if (!email || !password) return null;
  return (
    "Basic " +
    Buffer.from(`${email}:${password}`, "utf8").toString("base64")
  );
}

async function lncrawlGet(path) {
  const auth = lncrawlAuthHeader();
  if (!auth) {
    throw new Error(
      "Lncrawl: set LNCRAWL_EMAIL and LNCRAWL_PASSWORD in the server config to fetch from lncrawl.bitanon.dev"
    );
  }
  const res = await fetch(`${LNCRAWL_API}${path}`, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
      Accept: "application/json",
      Authorization: auth,
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Lncrawl API HTTP ${res.status} for ${path}`);
  return res.json();
}

function lncrawlNovelId(url) {
  const m = String(url || "").match(/\/novel\/([0-9a-f-]{36})/i);
  return m ? m[1] : null;
}

function lncrawlChapterId(url) {
  const m = String(url || "").match(/\/read\/([0-9a-f-]{36})/i);
  return m ? m[1] : null;
}

/** Search the existing catalogue only (no cross-source search job). */
export async function searchLncrawl(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await lncrawlGet(
    `/novels?search=${encodeURIComponent(q)}&offset=0&limit=${limit}&sort=updated`
  );
  const novels = data?.items || [];
  // A catalogue entry only lists chapters; the content may never have been
  // crawled (is_available=false), so most novels are bare listings with no
  // readable chapters. Check the first chapter of each novel so the caller
  // can tell a usable novel from a bare listing. One small parallel call
  // per novel (5s cap each); a failure/timeout means "unknown", not "no".
  const checks = await Promise.allSettled(
    novels.map(async (n) => {
      if (!n?.id) return null;
      try {
        const c = await Promise.race([
          lncrawlGet(`/novel/${n.id}/chapters?offset=0&limit=1`),
          new Promise((_, rej) =>
            setTimeout(() => rej(new Error("check timeout")), 5000)
          ),
        ]);
        const first = (c?.items || [])[0];
        return first ? first.is_available === true : null;
      } catch {
        return null;
      }
    })
  );
  return novels.map((n, i) => {
    const hasContent =
      checks[i]?.status === "fulfilled" ? checks[i].value : null;
    return {
      title: n?.title || "",
      url: n?.id ? `https://lncrawl.bitanon.dev/novel/${n.id}` : n?.url || "",
      chapters: typeof n?.chapter_count === "number" ? n.chapter_count : 0,
      author: n?.authors || "",
      language: n?.language || "",
      source: n?.domain || "",
      // true = first chapter has content (novel is crawled/usable),
      // false = first chapter has no content (bare listing, not fetched),
      // null = could not check.
      hasContent,
    };
  });
}

async function lncrawlNovelMeta(novelId) {
  const n = await lncrawlGet(`/novel/${novelId}`);
  // Most catalogue novels list chapters that were never crawled
  // (is_available=false), so the chapter list exists but there is no
  // readable content. Check the first chapter so the caller can warn
  // the user instead of letting them convert an empty book.
  let hasContent = null;
  try {
    const c = await Promise.race([
      lncrawlGet(`/novel/${novelId}/chapters?offset=0&limit=1`),
      new Promise((_, rej) =>
        setTimeout(() => rej(new Error("check timeout")), 5000)
      ),
    ]);
    const first = (c?.items || [])[0];
    hasContent = first ? first.is_available === true : null;
  } catch {
    hasContent = null;
  }
  return {
    title: n?.title || "",
    author: n?.authors || "",
    cover: n?.cover_url || "",
    description: String(n?.synopsis || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    // true = first chapter has content (novel is crawled/usable),
    // false = first chapter has no content (bare listing, not fetched),
    // null = could not check.
    hasContent,
  };
}

async function tocLncrawl(url) {
  const novelId = lncrawlNovelId(url);
  if (!novelId)
    throw new Error("Lncrawl: could not read the novel id from the URL");
  const items = [];
  let offset = 0;
  const limit = 100;
  for (;;) {
    const data = await lncrawlGet(
      `/novel/${novelId}/chapters?offset=${offset}&limit=${limit}`
    );
    const chaps = data?.items || [];
    for (const ch of chaps) {
      if (!ch?.id) continue;
      items.push({
        url: `https://lncrawl.bitanon.dev/read/${ch.id}`,
        title: ch.title || `Chapter ${ch.serial ?? items.length + 1}`,
        _num: typeof ch.serial === "number" ? ch.serial : items.length + 1,
      });
    }
    offset += chaps.length;
    const total = typeof data?.total === "number" ? data.total : null;
    if (chaps.length === 0) break;
    if (total !== null && offset >= total) break;
    if (total === null && chaps.length < limit) break;
  }
  if (!items.length)
    throw new Error("Lncrawl: no chapters found for this novel");
  return items;
}

function lncrawlTextToHtml(text) {
  const esc = String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return esc
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`)
    .join("");
}

async function bodyLncrawl(url) {
  const chapterId = lncrawlChapterId(url);
  if (!chapterId)
    throw new Error("Lncrawl: could not read the chapter id from the URL");
  const data = await lncrawlGet(`/chapter/${chapterId}/read`);
  const content = data?.content || "";
  if (!content.trim())
    throw new Error(
      "Lncrawl: this chapter has no readable content yet — open it once in the lncrawl reader, or use Fetch Latest on the novel page, then try again"
    );
  // The API returns either HTML (with <p>/<br>) or plain prose text.
  if (/<(p|br|div|span)[\s>]/.test(content)) return sanitizeHtml(content);
  return lncrawlTextToHtml(content);
}

// --- Noveli.to (noveli.to / "Novelito"): a Vite SPA whose pages are
// client-side shells, so TOC/chapters come from its open REST API.
// No login needed. The chapter-content endpoint returns 403 to plain
// requests ("automated scraping agents are strictly prohibited"), so
// every API call sends a browser User-Agent + Referer.
//   GET /api/novels/<slug>                        -> novel meta (title,
//     author, cover_image [relative], description [HTML], chapter_count)
//   GET /api/novels/<slug>/chapters               -> ALL chapters in one
//     call (limit/offset are ignored); each has chapter_number, title,
//     slug. Reader URL: /novel/<novel-slug>/<chapter-slug>.
//   GET /api/novels/<slug>/chapters/<chapter-slug> -> chapter detail;
//     the prose is in `paragraphs` (a list of {id, text, html}), NOT
//     in content/raw_content/compressed_content (all null). The first
//     paragraphs are reader-settings UI that leaked into the list
//     ("Provided by Noveli.to", "Settings", "Font Size", "A", "16px",
//     "Font Family", "Background Color") plus a support footer at the
//     end — filtered by exact text. Paragraphs also carry zero-width
//     characters (U+200B/U+200C/U+200D), stripped here.
//   GET /api/novels/search?q=&limit=              -> search results.
// NOTE: a chapter slug's embedded number is the SOURCE site's number
// and does NOT match noveli's chapter_number (ch. 500's slug says 503),
// so chapters are always fetched by slug, never by parsed number.
const NOVELI_API = "https://noveli.to/api";
const NOVELI_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

// noveli.to sits behind Cloudflare, which blocks the Heroku server's
// datacenter IP (403) even with a browser User-Agent. Route the API
// calls through a CORS proxy instead. Proxy behaviour is endpoint-
// specific (verified live 2026-11-08): the self-hosted CF Worker
// proxy opens the list/meta/search endpoints but noveli.to refuses
// chapter DETAIL through it ("direct chapter extraction is not
// permitted"), while the Lovable proxy opens all four endpoints.
// So try Lovable first, then the CF Worker, then direct (direct works
// from non-Heroku environments).
const NOVELI_PROXIES = [
  "https://loveable-proxy-forwebtoepub.lovable.app/api/proxy?url=",
  "https://epub-cors-proxy.telegram-cf-proxy.workers.dev/api/proxy?url=",
  "",
];

async function noveliGet(path, novelSlug) {
  const target = `${NOVELI_API}${path}`;
  let lastErr = null;
  for (let pi = 0; pi < NOVELI_PROXIES.length; pi++) {
    const proxy = NOVELI_PROXIES[pi];
    try {
      const res = await fetch(buildUrl(proxy, target), {
        headers: {
          "User-Agent": NOVELI_UA,
          Accept: "application/json",
          Referer: novelSlug
            ? `https://noveli.to/novel/${novelSlug}`
            : "https://noveli.to/",
        },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok)
        throw new Error(`Noveli API HTTP ${res.status} for ${path}`);
      return res.json();
    } catch (e) {
      lastErr = e;
      // noveli.to rate-limits chapter detail after a burst of ~8 requests
      // (2026-11-26: a 16-concurrent job failed half its chapters, while
      // sequential fetches all succeeded). Don't burn through the remaining
      // proxies in the same second — pause so the throttle window can pass.
      if (pi < NOVELI_PROXIES.length - 1) await sleep(2000);
    }
  }
  throw lastErr || new Error(`Noveli API failed for ${path}`);
}

function noveliNovelSlug(url) {
  const m = String(url || "").match(/\/novels?\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

function noveliChapterSlug(url) {
  // Reader URLs are /novel/<novel-slug>/<chapter-slug> (the site also
  // serves /novels/<slug> for novel pages, so accept both).
  const m = String(url || "").match(/\/novels?\/[^/?#]+\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Search noveli.to's catalogue. */
export async function searchNoveli(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await noveliGet(
    `/novels/search?q=${encodeURIComponent(q)}&limit=${limit}`
  );
  const novels = data?.data || [];
  return novels.map((n) => ({
    title: n?.title || "",
    url: n?.slug ? `https://noveli.to/novel/${n.slug}` : "",
    chapters:
      typeof n?.chapter_count === "number" ? n.chapter_count : 0,
    author: n?.author || "",
    language: n?.original_language || "",
    source: n?.source_type || "",
  }));
}

async function noveliNovelMeta(novelSlug) {
  const n =
    (await noveliGet(`/novels/${encodeURIComponent(novelSlug)}`, novelSlug))
      ?.data || {};
  const cover = n?.cover_image
    ? n.cover_image.startsWith("http")
      ? n.cover_image
      : `https://noveli.to${n.cover_image.startsWith("/") ? "" : "/"}${n.cover_image}`
    : "";
  return {
    title: n?.title || "",
    author: n?.author || "",
    cover,
    description: String(n?.description || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  };
}

async function tocNoveli(url) {
  const novelSlug = noveliNovelSlug(url);
  if (!novelSlug)
    throw new Error("Noveli: could not read the novel slug from the URL");
  const data = await noveliGet(
    `/novels/${encodeURIComponent(novelSlug)}/chapters`,
    novelSlug
  );
  const chaps = data?.chapters || [];
  if (!chaps.length)
    throw new Error("Noveli: no chapters found for this novel");
  return chaps
    .filter((ch) => ch?.slug)
    .map((ch) => ({
      url: `https://noveli.to/novel/${novelSlug}/${ch.slug}`,
      title: ch.title || `Chapter ${ch.chapter_number ?? ""}`.trim(),
      _num:
        typeof ch.chapter_number === "number"
          ? ch.chapter_number
          : undefined,
    }));
}

// Reader-settings UI that leaks into the chapter `paragraphs` list,
// plus the support footer. Matched on exact trimmed text.
const NOVELI_JUNK_PARAGRAPHS = new Set([
  "Provided by Noveli.to",
  "Settings",
  "Font Size",
  "A",
  "16px",
  "Font Family",
  "Background Color",
  "If you want to support more free releases please read on Noveli.to",
]);

async function bodyNoveli(url) {
  const novelSlug = noveliNovelSlug(url);
  const chapterSlug = noveliChapterSlug(url);
  if (!novelSlug || !chapterSlug)
    throw new Error(
      "Noveli: could not read the novel/chapter slug from the URL"
    );
  const data = await noveliGet(
    `/novels/${encodeURIComponent(novelSlug)}/chapters/${encodeURIComponent(chapterSlug)}`,
    novelSlug
  );
  const paras = data?.chapter?.paragraphs || [];
  const texts = paras
    .map((p) => (typeof p === "string" ? p : p?.text || ""))
    // Strip zero-width characters used as invisible watermarking.
    .map((t) => t.replace(/[\u200B\u200C\u200D\uFEFF]/g, ""))
    .map((t) => t.trim())
    .filter((t) => t && !NOVELI_JUNK_PARAGRAPHS.has(t));
  // Some chapters were never fully imported into noveli.to: the API
  // returns only the reader chrome and the chapter title (word_count
  // ~20, no prose). The full text still lives on the chapter's source
  // site (source_url, e.g. novelbuddy), so fetch it there instead of
  // shipping an empty chapter. A chapter counts as empty when nothing
  // survives the junk filter, when all that survives is the title
  // itself, or when the surviving text is under 100 chars.
  const chapterTitle = (data?.chapter?.title || "").trim();
  const onlyTitle =
    texts.length > 0 &&
    chapterTitle.length > 0 &&
    texts.every((t) => chapterTitle.includes(t) || t.includes(chapterTitle));
  const proseLen = texts.join(" ").length;
  const sourceUrl = data?.chapter?.source_url || "";
  if ((!texts.length || onlyTitle || proseLen < 100) && sourceUrl) {
    try {
      const srcHost = new URL(sourceUrl).hostname;
      if (srcHost && !srcHost.includes("noveli.to")) {
        const html = await fetchChapterContent(sourceUrl);
        if (html && html.replace(/<[^>]+>/g, "").trim().length >= 100)
          return html;
      }
    } catch {
      /* source fetch failed — fall through to the noveli text below */
    }
  }
  if (!texts.length)
    throw new Error("Noveli: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

// --- ReadNovelEU (readnovel.eu): a Next.js app whose novel and chapter
// pages carry their data in __NEXT_DATA__. The generic parser misreads
// the TOC pagination links (/novel/<slug>?page=N#chapters) as chapters
// (it returned 102 "chapters" that were pagination links, not chapters),
// so a dedicated parser is needed.
//   Novel page: /novel/<slug> — pageProps.novel (title, author,
//     chapterCount) and pageProps.toc.items (100 chapters/page:
//     {number, title}). TOC paginates as /novel/<slug>?page=N.
//   Chapter URL: /chapter/<slug>-<number>.
//   Chapter page: pageProps.data.chapter.paragraphs (plain strings = prose).
// Verified live on Renegade Immortal (2090 chapters): TOC 100/page,
// chapter 1 has 100 paragraphs, 3467 words, all clean prose.
const READNOVELEU_ORIGIN = "https://readnovel.eu";

function readnovelEuNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Extract and parse the __NEXT_DATA__ JSON blob from a Next.js page. */
function readnovelEuNextData(html) {
  const m = String(html || "").match(
    /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i
  );
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

function readnovelEuPageProps(html) {
  const data = readnovelEuNextData(html);
  return data?.props?.pageProps || null;
}

/**
 * The chapter number the title itself states ("Chapter 27 ...", "CH 29").
 * The site's toc item `number` is NOT the reading order — it is the order
 * the chapters were imported, so a novel can arrive rotated (e.g. "The Cop
 * with Supernatural Power" lists number=1 as "Chapter 27" and number=22
 * as "Chapter 1"). The chapter page confirms it: URL ...-22 serves
 * "Chapter 1", URL ...-1 serves "Chapter 27". So the TOC must be ordered
 * by the title's number, while the URL keeps using the item's number
 * (that is how the site addresses the chapter).
 */
function readnovelEuTitleNumber(title) {
  const m = String(title || "").match(/^\s*(?:chapter|ch)\.?\s*(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

async function tocReadNovelEu(tocUrl) {
  const slug = readnovelEuNovelSlug(tocUrl);
  if (!slug)
    throw new Error("ReadNovelEU: could not read the novel slug from the URL");
  const base = `${READNOVELEU_ORIGIN}/novel/${encodeURIComponent(slug)}`;
  const firstHtml = await smartGetText(base, 15000, 45000);
  const firstProps = readnovelEuPageProps(firstHtml);
  const firstToc = firstProps?.toc;
  if (!firstToc?.items?.length)
    throw new Error("ReadNovelEU: no chapters found for this novel");
  // The TOC paginates 100/page; read the page list from toc.ranges
  // (fallback: derive it from the novel's chapterCount).
  const ranges = Array.isArray(firstToc.ranges) ? firstToc.ranges : [];
  let maxPage = 1;
  for (const r of ranges)
    if (typeof r?.page === "number") maxPage = Math.max(maxPage, r.page);
  const count = firstProps?.novel?.chapterCount;
  if (typeof count === "number" && count > 0)
    maxPage = Math.max(maxPage, Math.ceil(count / 100));
  const byNumber = new Map();
  const collect = (props) => {
    for (const item of props?.toc?.items || []) {
      const n = item?.number;
      if (typeof n !== "number" || byNumber.has(n)) continue;
      const title = item.title || `Chapter ${n}`;
      // Sort by the number the title states (the true reading order);
      // fall back to the item's number when the title carries none.
      const sortNum = readnovelEuTitleNumber(title) ?? n;
      byNumber.set(n, {
        url: `${READNOVELEU_ORIGIN}/chapter/${encodeURIComponent(slug)}-${n}`,
        title,
        _num: n,
        _sort: sortNum,
      });
    }
  };
  collect(firstProps);
  if (maxPage > 1) {
    const pageUrls = [];
    for (let p = 2; p <= Math.min(maxPage, 400); p++) pageUrls.push(`${base}?page=${p}`);
    const htmls = await fetchPagesComplete(pageUrls, 4, (u) => smartGetText(u, 15000, 45000));
    for (const html of htmls) {
      if (!html) continue;
      collect(readnovelEuPageProps(html));
    }
  }
  const out = [...byNumber.values()].sort(
    (a, b) => a._sort - b._sort || a._num - b._num
  );
  if (!out.length)
    throw new Error("ReadNovelEU: no chapters found for this novel");
  return out;
}

async function bodyReadNovelEu(chapterUrl) {
  const html = await smartGetText(chapterUrl, 15000, 45000);
  const props = readnovelEuPageProps(html);
  const paras = props?.data?.chapter?.paragraphs || [];
  const texts = paras
    .map((p) => (typeof p === "string" ? p : p?.text || ""))
    .map((t) => t.replace(/[ ‌‍﻿]/g, "").trim())
    .filter(Boolean);
  if (!texts.length)
    throw new Error("ReadNovelEU: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

// ---- Google Sites (sites.google.com/view/<site>/<novel>) -------------------
// A Google Sites novel site: the novel page is /view/<site>/<novel-slug> and
// its chapters are /view/<site>/<novel-slug>/<chapter-slug> (e.g. aum-1).
// Google hosts it (server ESF), so there is no Cloudflare wall and no login;
// the pages are plain server-rendered HTML. Chapter prose lives in
// <p class="zfr3Q CDt4Ke"> elements (69 paragraphs, ~14k chars on ch. 1).
// The sidebar lists every novel on the site, so the TOC must filter to links
// under this novel's own path only.

function googleSitesNovelPath(tocUrl) {
  try {
    const u = new URL(tocUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    // /view/<site>/<novel-slug>[/...]
    if (parts.length >= 3 && parts[0] === "view") {
      return { origin: u.origin, site: parts[1], novel: parts[2] };
    }
  } catch {
    /* ignore */
  }
  return null;
}

async function tocGoogleSites(tocUrl) {
  const np = googleSitesNovelPath(tocUrl);
  if (!np)
    throw new Error("GoogleSites: could not read the novel path from the URL");
  const base = `${np.origin}/view/${np.site}/${np.novel}`;
  const prefix = `/view/${np.site}/${np.novel}/`;
  const doc = parseHtml(await smartGetText(base, 15000, 45000));
  const byNumber = new Map();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    const abs = absoluteUrl(np.origin, href);
    let path = "";
    try {
      path = new URL(abs).pathname;
    } catch {
      continue;
    }
    if (!path.startsWith(prefix)) continue;
    const slug = path.slice(prefix.length).split("/")[0];
    if (!slug) continue;
    const m = slug.match(/(\d+)$/);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (byNumber.has(n)) continue;
    byNumber.set(n, {
      url: abs,
      title: (a.textContent || "").trim() || `Chapter ${n}`,
      _num: n,
    });
  }
  const out = [...byNumber.values()].sort((a, b) => a._num - b._num);
  if (!out.length)
    throw new Error("GoogleSites: no chapters found for this novel");
  return out;
}

async function bodyGoogleSites(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 15000, 45000));
  const texts = [];
  for (const p of doc.querySelectorAll("p.zfr3Q.CDt4Ke")) {
    const t = (p.textContent || "").replace(/[ ‌‍﻿]/g, "").trim();
    if (t) texts.push(t);
  }
  if (!texts.length)
    throw new Error("GoogleSites: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

/** Novel meta for Google Sites. The page <title> is "<site-name> - <novel-title>"
 * (e.g. "loveeattea - An Unbreakable Marriage"), and the site name is not a
 * known brand, so cleanBookTitle would leave it in. Take the part after the
 * last " - " as the novel title. */
async function googleSitesMeta(tocUrl) {
  const html = await smartGetText(tocUrl, 15000, 45000);
  const ogTitle = (html.match(/property="og:title" content="([^"]*)"/) || [])[1] || "";
  const titleTag = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
  const raw = (ogTitle || titleTag).replace(/\s+/g, " ").trim();
  if (!raw) return null;
  const parts = raw.split(" - ").map((s) => s.trim()).filter(Boolean);
  const title = parts.length > 1 ? parts[parts.length - 1] : raw;
  const cover = (html.match(/property="og:image" content="([^"]*)"/) || [])[1] || "";
  const description = (html.match(/property="og:description" content="([^"]*)"/) || [])[1] || "";
  return {
    title,
    author: "",
    cover,
    description: description.replace(/&amp;/g, "&").replace(/&quot;/g, '"').trim(),
  };
}

// --- WuxiaDreams (wuxiadreams.com): an Astro site (CF-fronted but not
// blocking; free, no login).
//   Novel page: /novel/<slug> — "Chapters" list, 100/page, paginated as
//     /novel/<slug>?page=N. Chapter links href="/novel/<slug>/chapter-<N>".
//   Chapter URL: /novel/<slug>/chapter-<N>.
//   Chapter prose: <p class="whitespace-pre-wrap"> (91 paragraphs,
//     10,906 chars on ch. 1).
//   Search: GET /novels?q=<query> (/search 404s).
//   Title: "<Title> (novel)" — strip the " (novel)" suffix.
// Verified live on Shadow Slave (2720 chapters / 28 pages).
const WUXIADREAMS_ORIGIN = "https://wuxiadreams.com";

function wuxiadreamsNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

async function tocWuxiadreams(tocUrl) {
  const slug = wuxiadreamsNovelSlug(tocUrl);
  if (!slug)
    throw new Error("WuxiaDreams: could not read the novel slug from the URL");
  const base = `${WUXIADREAMS_ORIGIN}/novel/${encodeURIComponent(slug)}`;
  const collect = (doc) => {
    const out = [];
    for (const a of doc.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href") || "";
      const m = href.match(
        new RegExp(`/novel/${slug}/chapter-(\\d+)(?:[/?#]|$)`, "i")
      );
      if (!m) continue;
      const n = parseInt(m[1], 10);
      // The link holds the title in a <span> plus a date/word-count row;
      // take the title span so the chapter title is clean.
      const title = (
        a.querySelector("span")?.textContent ||
        a.textContent ||
        ""
      )
        .replace(/\s+/g, " ")
        .trim();
      out.push({
        url: absoluteUrl(WUXIADREAMS_ORIGIN, href),
        title: title || `Chapter ${n}`,
        _num: n,
      });
    }
    return out;
  };
  const firstHtml = await smartGetText(base, 15000, 45000);
  // Max page from pagination links (?page=N).
  let maxPage = 1;
  for (const m of firstHtml.matchAll(/[?&]page=(\d+)/g)) {
    maxPage = Math.max(maxPage, parseInt(m[1], 10));
  }
  const byNumber = new Map();
  for (const c of collect(parseHtml(firstHtml))) {
    if (!byNumber.has(c._num)) byNumber.set(c._num, c);
  }
  if (maxPage > 1) {
    const pageUrls = [];
    for (let p = 2; p <= Math.min(maxPage, 400); p++) pageUrls.push(`${base}?page=${p}`);
    const htmls = await fetchPagesComplete(pageUrls, 4, (u) => smartGetText(u, 15000, 45000));
    for (const html of htmls) {
      if (!html) continue;
      for (const c of collect(parseHtml(html))) {
        if (!byNumber.has(c._num)) byNumber.set(c._num, c);
      }
    }
  }
  const out = [...byNumber.values()].sort((a, b) => a._num - b._num);
  if (!out.length)
    throw new Error("WuxiaDreams: no chapters found for this novel");
  return out;
}

async function bodyWuxiadreams(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 15000, 45000));
  const texts = [];
  for (const p of doc.querySelectorAll("p.whitespace-pre-wrap")) {
    const t = (p.textContent || "").replace(/[ ‌‍﻿]/g, "").trim();
    if (t) texts.push(t);
  }
  if (!texts.length)
    throw new Error("WuxiaDreams: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

/** Search wuxiadreams.com's catalogue: GET /novels?q=<query> (/search 404s). */

/** Novel meta for WuxiaDreams. The page <title>/og:title is
 * "<Title> (novel)" — strip the " (novel)" suffix. */
async function wuxiadreamsMeta(tocUrl) {
  const html = await smartGetText(tocUrl, 15000, 45000);
  const ogTitle =
    (html.match(/property="og:title" content="([^"]*)"/) || [])[1] || "";
  const titleTag = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
  const raw = (ogTitle || titleTag).replace(/\s+/g, " ").trim();
  if (!raw) return null;
  const title = raw.replace(/\s*\(novel\)\s*$/i, "").trim() || raw;
  const cover =
    (html.match(/property="og:image" content="([^"]*)"/) || [])[1] || "";
  const description =
    (html.match(/property="og:description" content="([^"]*)"/) || [])[1] || "";
  const doc = parseHtml(html);
  // The author is a link to /author/<slug> next to an "Author:" label.
  // It holds the display name in a <span> plus the username in parens in
  // a second <span>; take the first span only.
  const authorLink = doc.querySelector('a[href^="/author/"]');
  const author = (
    authorLink?.querySelector("span")?.textContent ||
    authorLink?.textContent ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim();
  return {
    title,
    author,
    cover,
    description: description.replace(/&amp;/g, "&").replace(/&quot;/g, '"').trim(),
  };
}

// --- MuBooks (mubooks.com): a Next.js App Router site (CF present but not
// blocking; free, no login).
//   Novel page: /novel/<slug> — the chapter list is plain
//     <a href="/novel/<slug>/<N>"> links on the novel page itself.
//   Chapter URL: /novel/<slug>/<number>.
//   Chapter prose: DEDICATED RSC parsing is required — the static HTML
//     <article> holds only paragraph 1; the rest streams in Next.js RSC
//     <script> payloads (self.__next_f.push([1,"..."])). Each payload is a
//     JSON string; JSON-decode it, then extract the
//     ["$","p",<key>,{"children":"<text>"}] paragraph children.
//     (Verified: ch. 1 yields ~105 paragraphs / ~26,700 chars.)
//   Search: GET /browse?q=<query> (/search 404s). Matches by title.
//   Title: "<Title> - Free Ongoing Web Novel | MuBooks" /
//     og:title "<Title> — MuBooks" — strip the suffix.
//   Author: embedded in og:description ("<Author>'s ongoing ... novel").
// Verified live on Qin Di (15 chapters).
const MUBOOKS_ORIGIN = "https://mubooks.com";

function mubooksNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

async function tocMubooks(tocUrl) {
  const slug = mubooksNovelSlug(tocUrl);
  if (!slug)
    throw new Error("MuBooks: could not read the novel slug from the URL");
  const base = `${MUBOOKS_ORIGIN}/novel/${encodeURIComponent(slug)}`;
  const doc = parseHtml(await smartGetText(base, 15000, 45000));
  const byNumber = new Map();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    const m = href.match(
      new RegExp(`/novel/${slug}/(\\d+)(?:[/?#]|$)`, "i")
    );
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (byNumber.has(n)) continue;
    // The first link's text is a generic "Start reading" button; use
    // "Chapter N" for generic labels.
    const rawTitle = (a.textContent || "").replace(/\s+/g, " ").trim();
    const title =
      rawTitle && !/^(start reading|read now|read)$/i.test(rawTitle)
        ? rawTitle
        : `Chapter ${n}`;
    byNumber.set(n, {
      url: absoluteUrl(MUBOOKS_ORIGIN, href),
      title,
      _num: n,
    });
  }
  const out = [...byNumber.values()].sort((a, b) => a._num - b._num);
  if (!out.length)
    throw new Error("MuBooks: no chapters found for this novel");
  return out;
}

/** Extract chapter prose from a Next.js App Router (RSC) chapter page.
 * The static <article> holds only paragraph 1; the rest streams in
 * self.__next_f.push([1,"..."]) payloads. Each payload is a JSON string;
 * decode it, then pull the ["$","p",key,{"children":"..."}] paragraphs. */
function mubooksRscParagraphs(html) {
  const texts = [];
  const seen = new Set();
  for (const m of String(html || "").matchAll(
    /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g
  )) {
    let decoded = "";
    try {
      decoded = JSON.parse(`"${m[1]}"`);
    } catch {
      continue;
    }
    for (const pm of decoded.matchAll(
      /\["\$","p",[^,]+,\{"children":"((?:[^"\\]|\\.)*)"\}\]/g
    )) {
      let t = "";
      try {
        t = JSON.parse(`"${pm[1]}"`);
      } catch {
        t = pm[1];
      }
      t = String(t || "")
        .replace(/[ ‌‍﻿]/g, "")
        .trim();
      if (!t || seen.has(t)) continue;
      seen.add(t);
      texts.push(t);
    }
  }
  return texts;
}

async function bodyMubooks(chapterUrl) {
  const html = await smartGetText(chapterUrl, 15000, 45000);
  let texts = mubooksRscParagraphs(html);
  if (!texts.length) {
    // Fallback: the static <article> (usually just paragraph 1).
    const doc = parseHtml(html);
    for (const p of doc.querySelectorAll("article p")) {
      const t = (p.textContent || "").replace(/[ ‌‍﻿]/g, "").trim();
      if (t) texts.push(t);
    }
  }
  if (!texts.length)
    throw new Error("MuBooks: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

/** Search mubooks.com's catalogue: GET /browse?q=<query> (/search 404s).
 * Matches by title. */

// --- NoBadNovel (nobadnovel.com): an Astro site with no search API — the
// /series listing is paginated (~24 per page) and the search box on the
// site filters client-side, so fetch the listing pages and filter by title.
export async function searchNoBadNovel(query, limit = 10) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const ORIGIN = "https://www.nobadnovel.com";
  const collect = (html) => {
    const doc = parseHtml(html);
    const out = [];
    for (const a of doc.querySelectorAll("a.line-clamp-2[href]")) {
      const href = a.getAttribute("href") || "";
      const m = href.match(/\/series\/([^/?#]+)\/?$/i);
      if (!m) continue;
      const title = (a.textContent || "").replace(/\s+/g, " ").trim();
      if (!title) continue;
      out.push({
        title,
        url: `${ORIGIN}/series/${decodeURIComponent(m[1])}`,
        chapters: 0,
        author: "",
        language: "",
        source: "",
      });
    }
    return out;
  };
  // Page 1 first: it also reveals how many listing pages exist.
  const first = await smartGetText(`${ORIGIN}/series`, 15000, 45000);
  let maxPage = 1;
  for (const m of first.matchAll(/\/series\/page\/(\d+)/g)) {
    maxPage = Math.max(maxPage, parseInt(m[1], 10));
  }
  const pages = [first];
  if (maxPage > 1) {
    const rest = await Promise.all(
      Array.from({ length: Math.min(maxPage, 20) - 1 }, (_, i) =>
        smartGetText(`${ORIGIN}/series/page/${i + 2}`, 15000, 45000).catch(() => "")
      )
    );
    pages.push(...rest);
  }
  const seen = new Set();
  const out = [];
  for (const html of pages) {
    if (!html) continue;
    for (const item of collect(html)) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      if (item.title.toLowerCase().includes(q)) {
        out.push(item);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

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

/** Novel meta for MuBooks. The <title> is
 * "<Title> - Free Ongoing Web Novel | MuBooks" and og:title is
 * "<Title> — MuBooks" — strip the suffix. The author is embedded in
 * og:description ("<Author>'s ongoing ... web novel"). */
async function mubooksMeta(tocUrl) {
  const html = await smartGetText(tocUrl, 15000, 45000);
  const ogTitle =
    (html.match(/property="og:title" content="([^"]*)"/) || [])[1] || "";
  const titleTag = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
  const raw = (ogTitle || titleTag).replace(/\s+/g, " ").trim();
  if (!raw) return null;
  const title = raw
    .replace(/\s*[—-]\s*(MuBooks|Free Ongoing Web Novel.*)$/i, "")
    .trim() || raw;
  const cover =
    (html.match(/property="og:image" content="([^"]*)"/) || [])[1] || "";
  const ogDesc =
    (html.match(/property="og:description" content="([^"]*)"/) || [])[1] || "";
  const description = ogDesc
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .trim();
  let author = "";
  const am = description.match(/^(.+?)'s ongoing\b/);
  if (am) author = am[1].trim();
  return { title, author, cover, description };
}

// --- Read-Novel (read-novel.com): an EmpireCMS site (CF-fronted but not
// blocking; free, no login).
//   Novel page: /novel<novelId>-<slug>.html
//   Chapter URL: /novel<novelId>-<slug>/chapter<chapterId>-chapter-<N>-<title-slug>.html
//   Chapter prose: <div class="chapter-content"> (exactly one per page).
//   Search: POST /e/search/index.php (keyboard, show, searchget) — it
//     302-redirects to /e/search/result/?searchid=<id>.
//   Title: "<Title> - Read Novel" — strip the suffix. No og: tags.
//     Cover is /files/novel/<slug>.jpg. Author is a[itemprop="author"].
//   TOC LIMITATION: the novel page only lists the FIRST 50 and LAST 6
//     chapters (56 total for a 6118-chapter novel). There is no pagination,
//     no bulk chapter-list endpoint, no RSS/sitemap, and the admin-ajax
//     list_chap endpoint 404s. The only way to get the full list is walking
//     the a#next_chap "Read next chapter" link on each chapter page.
//     Chapter URLs CANNOT be constructed from the number alone (chapterId
//     is a database ID that does not reliably equal N-1), so the TOC uses
//     the actual hrefs from the page / chain. The chain walk is sequential
//     and slow for very large novels, so it is capped at 2000 chain fetches
//     AND an 18 s wall-clock budget (the /api/toc preview answers within
//     24 s, so the walk must return before that or the preview errors);
//     it returns whatever was collected, deduped and sorted.
//     For novels with <=56 chapters the novel page alone is complete.
// Verified live on Martial Peak (6118 chapters).
const READNOVEL_ORIGIN = "https://read-novel.com";
const READNOVEL_CHAIN_MAX_FETCHES = 2000;
const READNOVEL_CHAIN_MAX_MS = 18_000;

function readnovelNovelPrefix(url) {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/^(\/novel\d+-[^/?#]+?)(?:\.html)?$/i);
    if (!m) return null;
    return { origin: u.origin, prefix: m[1] };
  } catch {
    return null;
  }
}

function readnovelChapterNumber(chapterUrl) {
  const m = String(chapterUrl || "").match(/\/chapter\d+-chapter-(\d+)-/i);
  return m ? parseInt(m[1], 10) : null;
}

async function tocReadNovel(tocUrl) {
  const np = readnovelNovelPrefix(tocUrl);
  if (!np)
    throw new Error("ReadNovel: could not read the novel path from the URL");
  const novelPageUrl = `${np.origin}${np.prefix}.html`;
  const byNumber = new Map();
  const addChapter = (url, title) => {
    const n = readnovelChapterNumber(url);
    if (typeof n !== "number" || byNumber.has(n)) return;
    byNumber.set(n, {
      url: absoluteUrl(np.origin, url),
      title: (title || "").trim() || `Chapter ${n}`,
      _num: n,
    });
  };
  const firstHtml = await smartGetText(novelPageUrl, 15000, 45000);
  const firstDoc = parseHtml(firstHtml);
  for (const a of firstDoc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    if (!href.startsWith(np.prefix + "/chapter")) continue;
    addChapter(href, a.textContent);
  }
  // Walk the #next_chap chain from chapter 1 to fill in the middle.
  const ch1 = byNumber.get(1);
  if (ch1) {
    const startedAt = Date.now();
    let fetches = 0;
    let nextUrl = ch1.url;
    const seenUrls = new Set([nextUrl]);
    while (nextUrl && fetches < READNOVEL_CHAIN_MAX_FETCHES) {
      if (Date.now() - startedAt > READNOVEL_CHAIN_MAX_MS) break;
      let html = "";
      try {
        html = await smartGetText(nextUrl, 15000, 45000);
      } catch {
        break;
      }
      fetches++;
      const doc = parseHtml(html);
      const next = doc.querySelector("a#next_chap");
      const href = next?.getAttribute("href") || "";
      if (!href) break;
      const abs = absoluteUrl(np.origin, href);
      if (seenUrls.has(abs)) break;
      seenUrls.add(abs);
      addChapter(abs, "");
      nextUrl = abs;
    }
  }
  const out = [...byNumber.values()].sort((a, b) => a._num - b._num);
  if (!out.length)
    throw new Error("ReadNovel: no chapters found for this novel");
  return out;
}

async function bodyReadNovel(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 15000, 45000));
  const container = doc.querySelector("div.chapter-content");
  if (!container)
    throw new Error("ReadNovel: this chapter has no readable content");
  const texts = [];
  for (const p of container.querySelectorAll("p")) {
    const t = (p.textContent || "").replace(/[ ‌‍﻿]/g, "").trim();
    if (t) texts.push(t);
  }
  // Fall back to the container's raw text if it has no <p> children.
  if (!texts.length) {
    const t = (container.textContent || "").replace(/[ ‌‍﻿]/g, "").trim();
    if (t) texts.push(t);
  }
  if (!texts.length)
    throw new Error("ReadNovel: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

/** Search read-novel.com's catalogue: POST /e/search/index.php with
 * keyboard=<query>, show=title,writer,byr, searchget=1. It 302-redirects
 * to /e/search/result/?searchid=<id>; follow the redirect and parse the
 * novel links from the results HTML. (Bare ?keyboard=X without the hidden
 * params returns no results, so the hidden params are required.)
 * The POST needs browser Referer/Origin headers — without them the server
 * closes the connection with no response. */
export async function searchReadNovel(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const body = new URLSearchParams({
    keyboard: q,
    show: "title,writer,byr",
    searchget: "1",
  }).toString();
  const res = await fetch(`${READNOVEL_ORIGIN}/e/search/index.php`, {
    method: "POST",
    headers: {
      ...DEFAULT_HEADERS,
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: `${READNOVEL_ORIGIN}/`,
      Origin: READNOVEL_ORIGIN,
    },
    body,
    redirect: "follow",
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`ReadNovel search failed: HTTP ${res.status}`);
  const html = await res.text();
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    const m = href.match(/^\/novel\d+-([^/?#]+)\.html$/i);
    if (!m) continue;
    const slug = m[1];
    if (seen.has(slug)) continue;
    // The card holds a "New" badge span and the title in the cover <img>
    // alt (e.g. alt="Martial Peak"); the link text alone is just "New".
    // Prefer the img alt, else the link text with a leading "New" stripped.
    const imgAlt = (a.querySelector("img")?.getAttribute("alt") || "").trim();
    let title = imgAlt;
    if (!title) {
      title = (a.textContent || "").replace(/\s+/g, " ").trim();
      title = title.replace(/^New\s+/i, "").trim();
    }
    if (!title) continue;
    seen.add(slug);
    out.push({
      title,
      url: `${READNOVEL_ORIGIN}/novel${href.match(/^\/novel(\d+)-/i)?.[1] || ""}-${slug}.html`,
      chapters: 0,
      author: "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Novel meta for Read-Novel. The <title> is "<Title> - Read Novel" —
 * strip the suffix. No og: tags. Cover is /files/novel/<slug>.jpg.
 * Author is a[itemprop="author"]. */
async function readnovelMeta(tocUrl) {
  const np = readnovelNovelPrefix(tocUrl);
  if (!np) return null;
  const html = await smartGetText(`${np.origin}${np.prefix}.html`, 15000, 45000);
  const titleTag = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
  const raw = titleTag.replace(/\s+/g, " ").trim();
  if (!raw) return null;
  const title = raw.replace(/\s*-\s*Read Novel\s*$/i, "").trim() || raw;
  const slug = np.prefix.replace(/^\/novel\d+-/i, "");
  const cover = `${np.origin}/files/novel/${slug}.jpg`;
  const doc = parseHtml(html);
  const author = (
    doc.querySelector('a[itemprop="author"]')?.textContent || ""
  ).trim();
  const description =
    (html.match(/name="description" content="([^"]*)"/i) || [])[1] || "";
  return {
    title,
    author,
    cover,
    description: description.replace(/&amp;/g, "&").replace(/&quot;/g, '"').trim(),
  };
}

/** Novel meta (title/author/description/cover) from the novel page's __NEXT_DATA__. */
async function readnovelEuMeta(tocUrl) {
  const slug = readnovelEuNovelSlug(tocUrl);
  if (!slug) return null;
  const html = await smartGetText(
    `${READNOVELEU_ORIGIN}/novel/${encodeURIComponent(slug)}`,
    15000,
    45000
  );
  const novel = readnovelEuPageProps(html)?.novel;
  if (!novel?.title) return null;
  return {
    title: novel.title || "",
    author: novel.author?.name || "",
    cover: novel.coverKey
      ? `https://cdn.wuxiaworld.eu/${novel.coverKey}-480.webp`
      : "",
    description: String(novel.description || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  };
}

/** Search readnovel.eu's catalogue: GET /search?q=... (the site's own
 * search form posts there; /browse?q= ignores the query and returns the
 * default listing). Results live in __NEXT_DATA__ pageProps.result.items
 * ({slug, title, chapterCount, authorName}). */
export async function searchReadNovelEu(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `${READNOVELEU_ORIGIN}/search?q=${encodeURIComponent(q)}`,
    15000,
    45000
  );
  const items = readnovelEuPageProps(html)?.result?.items || [];
  return items
    .filter((n) => n?.slug)
    .slice(0, limit)
    .map((n) => ({
      title: n?.title || "",
      url: `${READNOVELEU_ORIGIN}/novel/${n.slug}`,
      chapters:
        typeof n?.chapterCount === "number" ? n.chapterCount : 0,
      author: n?.authorName || "",
      language: n?.originalLanguage || "",
      source: n?.status || "",
    }));
}

// --- LightNovel.to (lightnovel.to): a Next.js site with an open chapters
// API. The novel page only renders 16 chapters (first 4 + last 12); the
// full list comes from GET /api/novel-chapters?slug=<slug>, which the
// site's own "Show all" button calls (verified live: 216 chapters for
// Ascendance of a Bookworm, each {id, slug, number, title}). Chapter
// prose lives in the .ln-prose div of the chapter page. The /api/search
// endpoint exists but returns {"total":0,"results":[]} for every query
// (verified in a real browser too), so search parses the
// server-rendered /search?q=... page instead.
const LIGHTNOVELTO_API = "https://lightnovel.to/api";
const LIGHTNOVELTO_ORIGIN = "https://lightnovel.to";

function lightNovelToNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Search lightnovel.to's catalogue via the server-rendered search page. */

async function tocLightNovelTo(url) {
  const novelSlug = lightNovelToNovelSlug(url);
  if (!novelSlug)
    throw new Error(
      "LightNovel.to: could not read the novel slug from the URL"
    );
  const res = await httpGet(
    `${LIGHTNOVELTO_API}/novel-chapters?slug=${encodeURIComponent(novelSlug)}`,
    {
      Accept: "application/json",
      Referer: `${LIGHTNOVELTO_ORIGIN}/novel/${novelSlug}`,
    }
  );
  if (!res.ok)
    throw new Error(`LightNovel.to chapters API HTTP ${res.status}`);
  const data = await res.json();
  const chaps = Array.isArray(data) ? data : data?.chapters || [];
  if (!chaps.length)
    throw new Error("LightNovel.to: no chapters found for this novel");
  return chaps
    .filter((ch) => ch?.slug)
    .map((ch) => ({
      url: `${LIGHTNOVELTO_ORIGIN}/novel/${novelSlug}/${ch.slug}`,
      title: ch.title || `Chapter ${ch.number ?? ""}`.trim(),
      _num: typeof ch.number === "number" ? ch.number : undefined,
    }));
}

async function bodyLightNovelTo(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const content = extractWithSelector(doc, ".ln-prose");
  if (!content || content.replace(/<[^>]+>/g, "").trim().length < 30)
    throw new Error("LightNovel.to: this chapter has no readable content");
  return content;
}

// --- ReadAllNovel.online ---
// The novel page server-renders the FULL chapter list: /novel/<slug> has
// every /novel/<slug>/chapter/<n> link (verified: A Court Of Lost Stars,
// 1,232 chapters, contiguous 1..1232). Chapter prose lives in
// .reader-content. The site's search API (/api.php?endpoint=search and
// /api/search) 404s server-side, so there is no dedicated server search
// here — the generic engine search covers it.
const READALLNOVEL_ORIGIN = "https://readallnovel.online";

function readAllNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

async function tocReadAllNovel(url) {
  const slug = readAllNovelSlug(url);
  if (!slug)
    throw new Error(
      "ReadAllNovel: could not read the novel slug from the URL"
    );
  // The novel page is large (~430 KB) and the site is slow to answer
  // (~7 s), so allow a longer per-attempt timeout than the 7 s default.
  const doc = parseHtml(
    await smartGetText(`${READALLNOVEL_ORIGIN}/novel/${slug}`, 15000, 45000)
  );
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    const m = href.match(
      new RegExp(`/novel/${slug}/chapter/(\\d+)(?:[/?#]|$)`, "i")
    );
    if (!m) continue;
    const abs = absoluteUrl(READALLNOVEL_ORIGIN, href);
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push({
      url: abs,
      title: (a.textContent || "").trim() || `Chapter ${m[1]}`,
      _num: parseInt(m[1], 10),
    });
  }
  if (!out.length)
    throw new Error("ReadAllNovel: no chapters found for this novel");
  out.sort((x, y) => (x._num ?? 0) - (y._num ?? 0));
  return out;
}

async function bodyReadAllNovel(url) {
  const doc = parseHtml(await getText(url));
  const content = extractWithSelector(doc, ".reader-content");
  if (!content || content.replace(/<[^>]+>/g, "").trim().length < 30)
    throw new Error("ReadAllNovel: this chapter has no readable content");
  return content;
}

// --- NovelRoll ---
// Laravel Livewire site. The novel page only renders the first/last few
// chapters; the full list is paginated at /book/<slug>?toc (page 1) and
// ?toc&page=2..N, 1,000 chapters per page (verified: Chaotic Sword God,
// 4,038 chapters across 5 pages). A real chapter link is
// /book/<slug>/chapter-<n>-<title>; the unreleased "forecast" chapter is
// just /book/<slug>/chapter-<n> with no title slug, so requiring the
// trailing hyphen after the number excludes it. Chapter prose lives in
// article.prose. Search is the /book?q=... page.
const NOVELROLL_ORIGIN = "https://novelroll.com";

function novelRollSlug(url) {
  const m = String(url || "").match(/\/book\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Search novelroll.com's catalogue via the /book?q=... page. */
export async function searchNovelRoll(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const doc = parseHtml(
    await smartGetText(
      `${NOVELROLL_ORIGIN}/book?q=${encodeURIComponent(q)}`,
      15000,
      45000
    )
  );
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    // Links may be relative (/book/<slug>) or absolute; match the
    // /book/<slug> portion either way.
    const m = href.match(/\/book\/([^/?#]+)(?:[/?#]|$)/i);
    if (!m || /chapter-\d/i.test(href)) continue;
    const slug = decodeURIComponent(m[1]);
    const abs = absoluteUrl(NOVELROLL_ORIGIN, href);
    if (seen.has(abs)) continue;
    // The card link often wraps only an <img> (no text); fall back to
    // the image alt or the link's own title attribute.
    let title = (a.textContent || "").trim();
    if (!title) {
      const img = a.querySelector("img[alt]");
      title = (img?.getAttribute("alt") || "").trim();
    }
    if (!title) title = (a.getAttribute("title") || "").trim();
    if (!title) continue;
    // Image alts read "<Title> webnovel cover" — strip that suffix.
    title = title.replace(/\s+webnovel cover$/i, "").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({
      title,
      url: abs,
      chapters: 0,
      author: "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}

async function tocNovelRoll(url) {
  const slug = novelRollSlug(url);
  if (!slug)
    throw new Error("NovelRoll: could not read the book slug from the URL");
  const out = [];
  const seen = new Set();
  const collect = (html) => {
    const doc = parseHtml(html);
    let added = 0;
    for (const a of doc.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href") || "";
      // Real chapter links are /book/<slug>/chapter-<n>-<title>, but
      // ~106 chapters have no title slug (/book/<slug>/chapter-<n>).
      // Both are real chapters (verified: ch. 2249 loads full prose).
      // The only non-chapter of that shape is the unreleased "forecast":
      // its button reads "When will Chapter N come out ?" and its list
      // entry carries class text-secondary. Exclude both forms.
      const m = href.match(
        new RegExp(`/book/${slug}/chapter-(\\d+)(?:-|[/?#]|$)`, "i")
      );
      if (!m) continue;
      const text = (a.textContent || "").trim();
      const cls = a.getAttribute("class") || "";
      if (/when will chapter \d+ come out/i.test(text)) continue;
      if (/\btext-secondary\b/i.test(cls)) continue;
      const abs = absoluteUrl(NOVELROLL_ORIGIN, href);
      if (seen.has(abs)) continue;
      seen.add(abs);
      out.push({
        url: abs,
        title: text || `Chapter ${m[1]}`,
        _num: parseInt(m[1], 10),
      });
      added++;
    }
    return added;
  };
  const firstHtml = await smartGetText(
    `${NOVELROLL_ORIGIN}/book/${slug}?toc`,
    15000,
    45000
  );
  collect(firstHtml);
  // The ?toc page paginates as ?toc&page=2..N; read the max page from its
  // pagination links, then fetch the rest in parallel.
  let maxPage = 1;
  for (const a of parseHtml(firstHtml).querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    const m = href.match(/[?&]page=(\d+)/i);
    if (m) maxPage = Math.max(maxPage, parseInt(m[1], 10));
  }
  if (maxPage > 1) {
    const pageUrls = [];
    for (let p = 2; p <= Math.min(maxPage, 400); p++)
      pageUrls.push(`${NOVELROLL_ORIGIN}/book/${slug}?toc&page=${p}`);
    const htmls = await fetchPagesComplete(pageUrls, 4, (u) => smartGetText(u, 15000, 45000));
    htmls.forEach((h) => h && collect(h));
  }
  if (!out.length)
    throw new Error("NovelRoll: no chapters found for this book");
  out.sort((x, y) => (x._num ?? 0) - (y._num ?? 0));
  return out;
}

async function bodyNovelRoll(url) {
  const doc = parseHtml(await getText(url));
  const content = extractWithSelector(doc, "article.prose");
  if (!content || content.replace(/<[^>]+>/g, "").trim().length < 30)
    throw new Error("NovelRoll: this chapter has no readable content");
  return content;
}

// --- NovelPing ---
// Laravel site. The novel page only renders the first 30 chapters; the
// full list comes from GET /ajax/chapter-archive?novelId=<slug> (verified:
// A Foodie Transmigrated into the Palace, all 1,648 chapters in one
// call). Chapter prose lives in .chr-c. Search is
// GET /ajax/search-novel?keyword=... (an HTML fragment of book links).
const NOVELPING_ORIGIN = "https://novelping.com";
const NOVELPING_AJAX = "https://novelping.com/ajax";

function novelPingSlug(url) {
  const m = String(url || "").match(/\/book\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Search novelping.com's catalogue via the chapter-archive search API. */
export async function searchNovelPing(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const doc = parseHtml(
    await getText(
      `${NOVELPING_AJAX}/search-novel?keyword=${encodeURIComponent(q)}`
    )
  );
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    // Unwrap proxy-rewritten hrefs first (the Lovable proxy
    // percent-encodes the real URL inside ?url=).
    const href = unwrapProxyUrl(a.getAttribute("href") || "");
    const m = href.match(/\/book\/([^/?#]+)(?:[/?#]|$)/i);
    if (!m || /chapter-\d/i.test(href)) continue;
    const abs = absoluteUrl(NOVELPING_ORIGIN, href);
    if (seen.has(abs)) continue;
    const title =
      (a.textContent || "").trim() ||
      (a.getAttribute("title") || "").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({
      title,
      url: abs,
      chapters: 0,
      author: "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}

// Search alphapolis.co.jp (GET /search?query=...; results link to
// /novel/<novelId>/<episodeId> — normalize to the work page
// /novel/<novelId>, which embeds the full episode list for tocAlphapolis).
// Verified live 2026-11-30 (probe, query "reincarnation"): 10 hits.
export async function searchAlphapolis(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  let html;
  try {
    html = await smartGetText(
      `https://alphapolis.co.jp/search?query=${encodeURIComponent(q)}`,
      7000,
      17000
    );
  } catch (e) {
    // Alphapolis answers 404 when the query matches nothing — that is an
    // empty result, not an error (verified live 2026-11-30: nonsense query
    // "zzzzqqqq" 404s while "reincarnation" returns 10 hits).
    if (e && e.status === 404) return [];
    throw e;
  }
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = unwrapProxyUrl(a.getAttribute("href") || "");
    const m = href.match(/\/novel\/(\d+)(?:\/\d+)?(?:[/?#]|$)/i);
    if (!m) continue;
    const abs = `https://www.alphapolis.co.jp/novel/${m[1]}`;
    if (seen.has(abs)) continue;
    const title =
      (a.textContent || "").trim() ||
      (a.getAttribute("title") || "").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({
      title,
      url: abs,
      chapters: 0,
      author: "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}

// Search asianovel.net (GET /?s=...; results are <article> cards, each
// linking to /story/<id>/). The card title lives in the cover image alt
// when present, else in the card text after the description ellipsis and
// before the author @handle. Verified live 2026-12-01 (probe, query
// "Price of Love"): the story /story/3927/ comes back first.
export async function searchAsianovel(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://www.asianovel.net/?s=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const art of doc.querySelectorAll("article")) {
    const a = art.querySelector("a[href]");
    if (!a) continue;
    const href = unwrapProxyUrl(a.getAttribute("href") || "");
    const m = href.match(/\/story\/(\d+)\/?(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://www.asianovel.net/story/${m[1]}/`;
    if (seen.has(abs)) continue;
    let title = "";
    const img = art.querySelector("img");
    if (img) title = (img.getAttribute("alt") || "").trim();
    if (!title) {
      const text = (art.textContent || "").replace(/\s+/g, " ").trim();
      if (text.includes("\u2026") && text.includes(" @")) {
        const after = text.split("\u2026").pop() || "";
        title = (after.split(" @")[0] || "").trim();
      }
    }
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search literotica.com (GET search.literotica.com/?query=...; results are
// /s/<slug> story links, title in the <h4> inside the link). The bare
// search URL is just the search page and ?q= returns nothing — ?query= is
// the working parameter. A /s/ chapter link resolves to its full series
// via tocLiterotica, so returning /s/ links is correct. Verified live
// 2026-12-01 (probe, query "dragon"): 50 story links.

// Search dasuitl.com (GET /?s=...; WordPress search — results are
// <article> elements, a mix of chapter posts (type-post, under /wn/) and
// novel pages (type-page, at the site root). Only the novel pages are
// usable search results. Verified live 2026-12-01 (probe, query
// "Child Actor"): the novel page comes back as a type-page article.
export async function searchDasuitl(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://dasuitl.com/?s=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const art of doc.querySelectorAll("article")) {
    const cls = art.getAttribute("class") || "";
    if (!cls.includes("type-page")) continue;
    const a = art.querySelector("a[href]");
    if (!a) continue;
    const href = unwrapProxyUrl(a.getAttribute("href") || "");
    const m = href.match(/^https:\/\/dasuitl\.com\/([^\/]+)\/?(?:[?#]|$)/i);
    if (!m) continue;
    if (m[1].toLowerCase() === "wn") continue;
    const abs = `https://dasuitl.com/${m[1]}/`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search xiaxuenovels.xyz (GET /?s=...; WordPress search — results are
// <article> elements, a mix of chapter posts (type-post) and novel pages
// (type-page). Only the novel pages are usable; the /novels/ listing page
// is a type-page too and must be excluded. Verified live 2026-12-01
// (probe, query "Bleach"): "Bleach: Secret Intentions" is the first
// type-page result.

// Search novelbuddy.com/.me via the JSON API the NovelSourcery extension
// uses: GET api.novelbuddy.me/titles/search?q=...&limit=...&page=1 returns
// {success, data: {items: [{name, url: "/<slug>", slug, ...}]}, message}.
// Verified live 2026-12-05: "shadow slave" returns Shadow Slave first,
// nonsense "zzzzqqqq" returns items: []. (The site's own search page and
// the older API were the ones returning errors — this route works.)
export async function searchNovelbuddy(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await getJson(
    `https://api.novelbuddy.me/titles/search?q=${encodeURIComponent(q)}&limit=${limit}&page=1`,
    12000
  );
  const items = data?.data?.items;
  if (!data?.success || !Array.isArray(items)) return [];
  const out = [];
  const seen = new Set();
  for (const it of items) {
    const name = (it.name || "").trim();
    const rel = it.url || (it.slug ? `/${it.slug}` : "");
    if (!name || !rel) continue;
    const abs = `https://novelbuddy.me${rel.startsWith("/") ? rel : "/" + rel}`;
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push({ title: name, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search novelphoenix.com (GET /search?keyword=...&type=title&page=1;
// results are li.novel-item rows, title in h4.novel-title, link to
// /novel/<slug>). Two traps, both verified live 2026-12-05: (1) a no-match
// page still renders 12 popular novels under section#popular-novels, so
// those rows are skipped — real results sit outside that section; (2) the
// search page is served via the Lovable proxy, so hrefs are proxy-wrapped
// and must be unwrapped. Title text carries "Rank N / Ch. N" after the
// first line, so only the first line is kept.
export async function searchNovelphoenix(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://novelphoenix.com/search?keyword=${encodeURIComponent(q)}&type=title&page=1`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const inPopular = (el) => {
    let p = el;
    while (p) {
      const cls = (p.getAttribute && p.getAttribute("class")) || "";
      if (cls.split(/\s+/).includes("popular-novels")) return true;
      p = p.parentElement;
    }
    return false;
  };
  const out = [];
  const seen = new Set();
  for (const li of doc.querySelectorAll("li.novel-item")) {
    if (inPopular(li)) continue;
    const a = li.querySelector("h4.novel-title a") || li.querySelector("a[href]");
    if (!a) continue;
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (raw.startsWith("/")) raw = "https://novelphoenix.com" + raw;
    const m = raw.match(/novelphoenix\.com\/novel\/([a-z0-9][a-z0-9\-]*)/i);
    if (!m) continue;
    const abs = `https://novelphoenix.com/novel/${m[1]}`;
    if (seen.has(abs)) continue;
    // Trim BEFORE splitting: the anchor text starts with a newline, so
    // splitting the raw text yields an empty first line (caught live
    // 2026-12-05 — every result was dropped by the title check).
    const title = (a.textContent || "").trim().split("\n")[0].trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search truyenfull.live (GET /tim-kiem/?tukhoa=...; results are
// h3.truyen-title links inside .list-truyen rows, pointing at
// /<slug>/). Verified live 2026-12-06: "dau pha thuong khung" returns the
// exact novel first; a no-match page shows a "Không tìm thấy" notice.
// Results are scoped to .list-truyen so the no-match page's related
// list (if any) cannot leak in as false hits.
export async function searchTruyenfull(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://truyenfull.live/tim-kiem/?tukhoa=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll(".list-truyen h3.truyen-title a")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (raw.startsWith("/")) raw = "https://truyenfull.live" + raw;
    const m = raw.match(/truyenfull\.live\/([a-z0-9][a-z0-9\-]*)\/?(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://truyenfull.live/${m[1]}/`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").trim().split("\n")[0].trim();
    if (!title) continue;
    seen.add(abs);
    // TruyenFull serves Vietnamese translations: tag the title with the
    // language (this site only) so search results read e.g.
    // "Đấu Phá Thương Khung (Vietnamese)".
    out.push({ title: `${title} (Vietnamese)`, url: abs, chapters: 0, author: "", language: "Vietnamese", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search skynovels.net (Spanish) via its JSON API:
// GET api.skynovels.net/api/novels?q=...&limit=...&page=1 returns
// {total, novels: [{id, nvl_name (slug), nvl_title, nvl_writer,
// nvl_chapters, ...}]}. Verified live 2026-12-06: "reencarnado" returns
// 99 (first: El Asesino Reencarnado es un Espadachín Genio);
// "?search=" is ignored by the API (returns the full 743-novel list),
// so q= is the working param. Nonsense "zzzzqqqq" returns 1 spurious
// fuzzy hit (a different novel each time) — a fuzzy-matcher quirk, not
// a fake search (99 real vs 1 spurious). HTML pages are an Angular SPA
// that times out from datacenter IPs, so the server uses the API only.

// Search chireads.com (French): GET /search?x=0&y=0&name=<query>.
// Results are div#content li a rows (title in the aria-label, link to
// /category/translatedtales/<slug>/ or /category/original/<slug>/).
// Verified live 2026-12-06: "Nécromancien !" returns the novel;
// nonsense "zzzzqqqq" shows "Aucune donnée n'est trouvée" and no rows.
export async function searchChireads(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://chireads.com/search?x=0&y=0&name=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("div#content li a")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (raw.startsWith("/")) raw = "https://chireads.com" + raw;
    const m = raw.match(/chireads\.com\/category\/(translatedtales|original)\/([^/?#]+)\/?(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://chireads.com/category/${m[1]}/${m[2]}/`;
    if (seen.has(abs)) continue;
    const title =
      ((a.getAttribute("aria-label") || "").trim() ||
        (a.textContent || "").trim().split("|")[0].trim());
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "French", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search novelfrance.fr (French) via its JSON API:
// GET novelfrance.fr/api/search?q=... returns {novels: [{title, slug}]}.
// Verified live 2026-12-06: "shadow" returns 12 (Shadow Slave first);
// nonsense "zzzzqqqq" returns 0. The param MUST be q= — ?query= and
// /api/novels?search= both ignore the query and return fixed lists.
export async function searchNovelFrance(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await getJson(
    `https://novelfrance.fr/api/search?q=${encodeURIComponent(q)}`,
    12000
  );
  const items = data?.novels;
  if (!Array.isArray(items)) return [];
  const out = [];
  const seen = new Set();
  for (const it of items) {
    const title = (it.title || "").trim();
    const slug = (it.slug || "").trim();
    if (!title || !slug) continue;
    const abs = `https://novelfrance.fr/novel/${slug}`;
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "French", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search xperimentalhamid.com (WordPress blog, ~2 novels):
// GET /?s=<query>. Results are /novels/ links to range pages
// ("The Amazing Son in Law Chapter 3001 to 4000") and chapter posts.
// Verified live 2026-12-06: "amazing son in law" returns range pages;
// nonsense returns no /novels/ links. Results are collapsed to one
// entry per novel (URL = the novel's tag page, title from the slug),
// since the TOC is built from the tag via the WP API.
export async function searchXperimentalhamid(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://xperimentalhamid.com/?s=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const small = new Set(["in", "of", "the", "a", "an", "and", "to"]);
  const titleFromSlug = (slug) =>
    slug
      .split("-")
      .map((w, i) => (i > 0 && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
      .join(" ");
  const slugFromUrl = (raw) => {
    let m = raw.match(/chapter-\d+-of-([a-z0-9][a-z0-9\-]*?)-novel-/i);
    if (m) return m[1];
    m = raw.match(/\/([a-z0-9][a-z0-9\-]*?)-novel-chapter-\d+/i);
    if (m) return m[1];
    m = raw.match(/\/([a-z0-9][a-z0-9\-]*?)-chapter-\d+-to-\d+/i);
    if (m) return m[1];
    m = raw.match(/chapter-\d+-to-\d+-of-([a-z0-9][a-z0-9\-]*?)-novel-/i);
    if (m) return m[1];
    return null;
  };
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href*=\"/novels/\"]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (raw.startsWith("/")) raw = "https://xperimentalhamid.com" + raw;
    const slug = slugFromUrl(raw);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({
      title: titleFromSlug(slug),
      url: `https://xperimentalhamid.com/tag/${slug}/`,
      chapters: 0,
      author: "",
      language: "",
      source: "",
    });
    if (out.length >= limit) break;
  }
  return out;
}

// --- wpd.my 34-site searches (6 Dec 2026) ---
// eFiction POST search (9 sites): the Lovable proxy ignores POST bodies,
// so search POSTs DIRECTLY (like searchReadNovel), never via smartGetText.
// Results are distinct viewstory.php?sid= links; age-gated stories link
// via a javascript:confirm href embedding the same URL with
// &warning=/&ageconsent= params, which are kept on the result URL.
function efictionSearchResults(html, searchUrl, limit) {
  const doc = parseHtml(html);
  const sU = new URL(searchUrl);
  const dir = sU.pathname.slice(0, sU.pathname.lastIndexOf("/") + 1);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    const raw = (a.getAttribute("href") || "").trim();
    const sidM = raw.match(/viewstory\.php\?sid=(\d+)/);
    if (!sidM) continue;
    const sid = sidM[1];
    if (seen.has(sid)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    const gate = [];
    for (const gm of raw.matchAll(/(?:^|[?&]|&amp;)(warning|ageconsent)=([^"'&\s;]+)/g)) {
      gate.push(`${gm[1]}=${gm[2]}`);
    }
    const abs = `${sU.origin}${dir}viewstory.php?sid=${sid}${gate.length ? "&" + gate.join("&") : ""}`;
    seen.add(sid);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

async function efictionSearchPost(origin, searchPath, params, limit) {
  const body = new URLSearchParams(params).toString();
  const target = `${origin}${searchPath}`;
  const headers = {
    ...DEFAULT_HEADERS,
    "Content-Type": "application/x-www-form-urlencoded",
    Referer: `${origin}/`,
    Origin: origin,
  };
  // Direct first; on a non-OK status or fetch error, retry through the
  // proxy pool (the Lovable proxy ignores POST bodies, so it is skipped).
  // Sycophanthex hosts intermittently 403 the dyno IP on POST (lumos
  // 403s even plain GETs at times) — the proxy routes use a different
  // egress IP. A valid empty result (nonsense query) is a 200 and is
  // returned as-is, never retried.
  const routes = ["", ...PROXIES.filter((p) => p && !p.includes("lovable"))];
  let lastErr = null;
  for (let i = 0; i < routes.length; i++) {
    try {
      const res = await fetch(buildUrl(routes[i], target), {
        method: "POST",
        headers,
        body,
        redirect: "follow",
        signal: AbortSignal.timeout(i === 0 ? 45000 : 20000),
      });
      if (!res.ok) {
        lastErr = new Error(`eFiction search failed: HTTP ${res.status}`);
        continue;
      }
      return efictionSearchResults(await res.text(), target, limit);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("eFiction search failed");
}

// Search psychfic.com (POST search.php, searchtype=title).
export async function searchPsychfic(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  return efictionSearchPost("https://psychfic.com", "/search.php", { searchtype: "title", searchterm: q, submit: "Submit" }, limit);
}

// Search siye.co.uk (POST search.php, searchtype=title; GET works too).
export async function searchSiye(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  return efictionSearchPost("https://siye.co.uk", "/search.php", { searchtype: "title", searchterm: q, submit: "Submit" }, limit);
}

// Search midnightwhispers.net (POST search.php, searchtype=title).
export async function searchMidnightwhispers(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  return efictionSearchPost("https://midnightwhispers.net", "/search.php", { searchtype: "title", searchterm: q, submit: "Submit" }, limit);
}

// Search mtt.just-once.net (POST /fanfiction/search.php, searchtype=title).
export async function searchMtt(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  return efictionSearchPost("https://mtt.just-once.net", "/fanfiction/search.php", { searchtype: "title", searchterm: q, submit: "Submit" }, limit);
}

// Search narutofic.org (POST search.php, searchtype=title).
export async function searchNarutofic(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  return efictionSearchPost("https://narutofic.org", "/search.php", { searchtype: "title", searchterm: q, submit: "Submit" }, limit);
}

// Search walkingtheplank.org (POST /archive/search.php, searchtype=title).
export async function searchWalkingtheplank(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  return efictionSearchPost("https://walkingtheplank.org", "/archive/search.php", { searchtype: "title", searchterm: q, submit: "Submit" }, limit);
}

// Search whofic.com — GET only: direct POST returns a 5 KB stub, but GET
// search.php?action=advanced&searchterm=...&wordlow=-500&wordhigh=1000000
// &submit=Go works (verified live 2026-12-06).
export async function searchWhofic(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const url = `https://whofic.com/search.php?action=advanced&searchterm=${encodeURIComponent(q)}&wordlow=-500&wordhigh=1000000&submit=Go`;
  const html = await smartGetText(url, 7000, 17000);
  return efictionSearchResults(html, url, limit);
}

// Search gluttonyfiction.com — POST-only, search.php?action=advanced with
// searchtype=advanced (the standard searchtype=title form returns 0).
export async function searchGluttonyfiction(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  return efictionSearchPost("https://gluttonyfiction.com", "/search.php?action=advanced", { searchterm: q, searchtype: "advanced", submit: "Search" }, limit);
}

// Search lumos.sycophanthex.com (POST search.php; searchtype=title must be
// set explicitly — the default penname option returns 0 for title words).

// Search mediaminer.org (GET /fanfic/src.php?srch=...&srcht=srcht — the
// srcht=srcht param selects Title search; without it the page returns the
// default Most Visited listing for any query). Results are
// /fanfic/s/<fandom>/<slug>/<id> story links.
export async function searchMediaminer(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://www.mediaminer.org/fanfic/src.php?srch=${encodeURIComponent(q)}&srcht=srcht`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) continue;
    if (raw.startsWith("/")) raw = "https://www.mediaminer.org" + raw;
    const m = raw.match(/mediaminer\.org(\/fanfic\/s\/[^/?#]+\/[^/?#]+\/\d+)\/?(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://www.mediaminer.org${m[1]}`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search althistory.com (XenForo GET /search/search?keywords=...; results
// are /threads/<slug>.<id>/ links).
export async function searchAlthistory(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://www.althistory.com/search/search?keywords=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  // Scope to the results list (.block-body): the whole page also carries
  // /threads/ links from the sidebar/trending widgets, and the sticky
  // "Welcome to AltHistory!" thread appears on every search page (even a
  // nonsense query) outside the results list.
  for (const a of doc.querySelectorAll(".block-body a[href]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) continue;
    if (raw.startsWith("/")) raw = "https://www.althistory.com" + raw;
    // Result title links point at the matching POST
    // (/threads/<slug>.<id>/page-N#post-M), not the thread root — accept
    // both and canonicalise to the thread root.
    const m = raw.match(/althistory\.com\/threads\/([^/?#]+\.\d+)(?:\/|$|[?#])/i);
    if (!m) continue;
    const abs = `https://www.althistory.com/threads/${m[1]}/`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Shared WordPress search (GET /?s=...): results are <article> cards; the
// title link is the story/post link. Used by pmdfanfiction, touchfluffytail
// and trekfanfiction (verified live 2026-12-06).
async function wordpressSearch(origin, query, limit) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(`${origin}/?s=${encodeURIComponent(q)}`, 7000, 17000);
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  const push = (a) => {
    if (!a) return;
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) return;
    if (raw.startsWith("/")) raw = origin + raw;
    if (!raw.startsWith(origin)) return;
    if (/\/(category|tag|author|page|feed)\//.test(raw)) return;
    if (raw.includes("#")) raw = raw.split("#")[0]; // drop #respond anchors
    if (seen.has(raw)) return;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) return;
    seen.add(raw);
    out.push({ title, url: raw, chapters: 0, author: "", language: "", source: "" });
  };
  for (const art of doc.querySelectorAll("article")) {
    const a =
      art.querySelector("h2 a[href], h1 a[href], .entry-title a[href]") ||
      art.querySelector("a[href]");
    push(a);
    if (out.length >= limit) return out;
  }
  if (!out.length) {
    // Themes that don't wrap results in <article> (trekfanfiction): the
    // result titles are h2 links.
    for (const a of doc.querySelectorAll("h2 a[href], .entry-title a[href]")) {
      push(a);
      if (out.length >= limit) break;
    }
  }
  return out;
}

// Search pmdfanfiction.com (WordPress GET /?s=...).
export async function searchPmdfanfiction(query, limit = 10) {
  return wordpressSearch("https://pmdfanfiction.com", query, limit);
}

// Search touchfluffytail.org (WordPress GET /?s=...).
export async function searchTouchfluffytail(query, limit = 10) {
  return wordpressSearch("https://touchfluffytail.org", query, limit);
}

// Search trekfanfiction.net (WordPress GET /?s=...).
export async function searchTrekfanfiction(query, limit = 10) {
  return wordpressSearch("https://trekfanfiction.net", query, limit);
}

// Search fictionalley-archive.org (GET /stories?Title=...). QUIRK: the
// Title filter only matches LOWERCASE queries (?Title=Blood returns 0,
// ?Title=blood returns genuine matches) — lowercase the query.
export async function searchFictionalley(query, limit = 10) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const html = await smartGetText(
    `https://fictionalley-archive.org/stories?Title=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) continue;
    if (raw.startsWith("/")) raw = "https://fictionalley-archive.org" + raw;
    const m = raw.match(/fictionalley-archive\.org(\/authors\/[^/?#]+\/[^/?#]+\.html)(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://fictionalley-archive.org${m[1]}`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search storiesofarda.com (GET /search?q=...; results are /story/<id> links).
export async function searchStoriesofarda(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://storiesofarda.com/search?q=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) continue;
    if (raw.startsWith("/")) raw = "https://storiesofarda.com" + raw;
    const m = raw.match(/storiesofarda\.com(\/story\/\d+)\/?(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://storiesofarda.com${m[1]}`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search readonlymind.com (GET /search/?q=...; results are
// /@<author>/<Story>/ links).
export async function searchReadonlymind(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://readonlymind.com/search/?q=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) continue;
    if (raw.startsWith("/")) raw = "https://readonlymind.com" + raw;
    const m = raw.match(/readonlymind\.com(\/@[^/?#]+\/[^/?#]+\/)(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://readonlymind.com${m[1]}`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search adult-fanfiction.org (GET search.php?q=... — the working param is
// q, NOT ?search= which returns the default page. Search lives on the
// per-fandom subdomain, not the portal; the naruto. subdomain is the one
// verified live 2026-12-06, so it is the search scope).
export async function searchAdultfanfiction(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://naruto.adult-fanfiction.org/search.php?q=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    const raw = (a.getAttribute("href") || "").trim();
    const m = raw.match(/story\.php\?no=(\d+)/);
    if (!m) continue;
    const abs = `https://naruto.adult-fanfiction.org/story.php?no=${m[1]}`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Search masseffect2.in (uCoz GET /search/?q=... — the form's real param is
// q, not ?query= which returns a homepage-ish page. Results are
// /publ/<section>-<id>-<n>-<m> chapter links, which is exactly what the
// TOC walker takes as its start URL).
export async function searchMasseffect2(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(
    `https://masseffect2.in/search/?q=${encodeURIComponent(q)}`,
    7000,
    17000
  );
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) continue;
    if (raw.startsWith("/")) raw = "https://masseffect2.in" + raw;
    const m = raw.match(/masseffect2\.in(\/publ\/\d+-\d+-\d+-\d+)(?:[?#]|$)/i);
    if (!m) continue;
    const abs = `https://masseffect2.in${m[1]}`;
    if (seen.has(abs)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(abs);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

async function tocNovelPing(url) {
  const slug = novelPingSlug(url);
  if (!slug)
    throw new Error("NovelPing: could not read the book slug from the URL");
  // The chapter-archive API is slow to answer (~5 s for a big book), so
  // allow a longer per-attempt timeout than the 7 s default. NOTE: the
  // response is an HTML fragment whose chapter links live inside
  // <template> elements, which linkedom's querySelectorAll does not
  // traverse — so extract the links with a regex on the raw HTML.
  const html = await smartGetText(
    `${NOVELPING_AJAX}/chapter-archive?novelId=${encodeURIComponent(slug)}`,
    15000,
    45000
  );
  const out = [];
  const seen = new Set();
  // Each chapter link is an <a> with a title="Chapter N: ..." attribute
  // (the visible text is nested in spans, so the title attribute is the
  // reliable source for the chapter title). Match EVERY anchor first,
  // then unwrap proxy-rewritten hrefs: the Lovable proxy percent-encodes
  // the real URL inside ?url=, so the literal /book/<slug>/chapter-
  // shape is absent from its HTML and a regex baked into the anchor
  // match finds 0 links there (verified: 0 matches on Lovable HTML vs
  // 1,625 on direct/CF-Worker HTML).
  const anchorRe = /<a[^>]*href="([^"]*)"[^>]*>/gi;
  const chapterRe = new RegExp(
    `\\/book\\/${slug}\\/chapter-(\\d+)(?:-|$)`,
    "i"
  );
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    const href = unwrapProxyUrl(m[1]);
    const cm = href.match(chapterRe);
    if (!cm) continue;
    const abs = absoluteUrl(NOVELPING_ORIGIN, href);
    if (seen.has(abs)) continue;
    seen.add(abs);
    const titleAttr = m[0].match(/title="([^"]*)"/i);
    out.push({
      url: abs,
      title:
        (titleAttr ? titleAttr[1].trim() : "") || `Chapter ${cm[1]}`,
      _num: parseInt(cm[1], 10),
    });
  }
  if (!out.length)
    throw new Error("NovelPing: no chapters found for this book");
  out.sort((x, y) => (x._num ?? 0) - (y._num ?? 0));
  return out;
}

async function bodyNovelPing(url) {
  const doc = parseHtml(await getText(url));
  const content = extractWithSelector(doc, ".chr-c, #chapter");
  if (!content || content.replace(/<[^>]+>/g, "").trim().length < 30)
    throw new Error("NovelPing: this chapter has no readable content");
  return content;
}

// --- CrescentMoon: the TOC is prose, not a chapter list. Headings read
// "Chapter N : title" and are followed by Part links (or, for single-part
// chapters, the heading itself is the link). The generic sweep returned
// 84 links titled only "Part 1"/"Part 2" starting mid-book, so walk
// .entry-content in document order, naming each link from its heading.
async function tocCrescentMoon(url) {
  const doc = parseHtml(await getText(url));
  const root = doc.querySelector(".entry-content") || doc;
  const out = [];
  const seen = new Set();
  let heading = "";
  // Order-preserving pass over block elements in document order.
  root.querySelectorAll("p, li, h1, h2, h3, h4").forEach((el) => {
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (/^Chapter\s+\d+\b/.test(text)) {
      heading = text;
      const direct = el.querySelector("a[href]");
      if (direct && !el.querySelector("ul")) {
        const abs = absoluteUrl(url, direct.getAttribute("href"));
        if (!seen.has(abs)) {
          seen.add(abs);
          out.push({ url: abs, title: heading });
        }
      }
      return;
    }
    el.querySelectorAll("a[href]").forEach((a) => {
      const abs = absoluteUrl(url, a.getAttribute("href"));
      if (seen.has(abs)) return;
      if (!/\/(20\d{2}\/\d{2}\/\d{2}\/|chapter|bmhs|bhms)/i.test(abs)) return;
      seen.add(abs);
      const part = (a.textContent || "").replace(/\s+/g, " ").trim();
      out.push({ url: abs, title: heading ? `${heading} (${part})` : part });
    });
  });
  return out;
}

async function tocNovelArrow(url) {
  const u = new URL(url);
  const parts = u.pathname.split("/").filter(Boolean);
  const slug = parts.includes("novel") ? parts[parts.indexOf("novel") + 1] : parts[parts.length - 1];
  const apiBase = `${u.origin}/api-web`;
  const listJson = await getJson(`${apiBase}/novels/${slug}/chapters?sort=asc`);
  return (listJson?.items || [])
    .filter((c) => c.chapter_id)
    .map((c, i) => ({
      url: `${apiBase}/novels/${slug}/chapters/${c.chapter_id}`,
      title: c.chapter_title || c.title || `Chapter ${i + 1}`,
    }));
}

async function tocNovelFull(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  let limit = 1;
  const options = doc.querySelectorAll("#indexselect option");
  if (options.length > 0) {
    limit = options.length;
  } else {
    const lastPageEl = doc.querySelector("li.last a");
    if (lastPageEl) {
      const rawHref = unwrapProxyUrl(lastPageEl.getAttribute("href") || "");
      const page =
        lastPageEl.getAttribute("data-page") ||
        new URL(rawHref, url).searchParams.get("page");
      if (page) limit = parseInt(page) + 1;
    }
  }
  const origin = new URL(url).origin;
  const collect = (h) => {
    const items = [];
    parseHtml(h)
      .querySelectorAll("#idData li a, #idData a, ul.list-chapter a, .list-chapter a, ul.chapter-list a")
      .forEach((a) => {
        const href = a.getAttribute("href");
        if (href) items.push({ url: absoluteUrl(origin, href), title: (a.textContent || "").trim() });
      });
    return items;
  };
  const results = collect(html);
  const urls = [];
  for (let i = 2; i <= limit; i++) urls.push(`${url}?page=${i}&per-page=50`);
  const htmls = await fetchPagesComplete(urls, 8, (u) => getText(u));
  htmls.forEach((h) => h && results.push(...collect(h)));
  return results;
}

/** POSTs to /api/reader/get, rotating egress routes when Turnstile blocks one. */

/** True when a block of text is mostly non-Latin (i.e. still needs translating). */

/** One call to a public translate endpoint. Returns "" when the route fails. */

/**
 * Translates raw paragraphs to English. Paragraphs are sent in small batches
 * separated by a newline; when the batch comes back with a different paragraph
 * count we re-translate that batch one paragraph at a time so nothing is lost
 * or misaligned (this was the cause of chapters staying in Chinese).
 */

function wattpadStoryId(url) {
  return url.match(/(?:\/story\/|story\/)([0-9]+)/)?.[1] || url.match(/wattpad\.com\/([0-9]+)/)?.[1] || null;
}

// Whole-book ZIP shortcut (verified live 2026-12-06, re-verified
// 2026-12-22): one request returns every part's HTML keyed by part id.
// Primed at TOC time, consumed by bodyWattpad; any failure falls back
// to per-part API fetches.
const wattpadZipCache = new Map(); // partId -> { html, at }
async function primeWattpadZip(storyId) {
  try {
    const r = await fetch(
      `https://www.wattpad.com/apiv2/?m=storytext&group_id=${storyId}&output=zip`,
      { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30000) }
    );
    if (!r.ok) return;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) return;
    const zip = await JSZip.loadAsync(buf);
    const now = Date.now();
    for (const [name, file] of Object.entries(zip.files)) {
      if (file.dir) continue;
      const html = await file.async("string");
      if (html.trim().length > 20) wattpadZipCache.set(name, { html, at: now });
    }
    if (wattpadZipCache.size > 20000) {
      for (const [k, v] of wattpadZipCache) if (now - v.at > 3600_000) wattpadZipCache.delete(k);
    }
  } catch { /* fallback: per-part fetches */ }
}

async function tocWattpad(url) {
  const storyId = wattpadStoryId(url);
  if (!storyId) throw new Error("Wattpad: could not extract story ID");
  const json = await getJson(
    `https://www.wattpad.com/api/v3/stories/${storyId}?fields=id,title,parts(id,title,url)`
  );
  const parts = json?.parts || [];
  if (!parts.length) throw new Error("Wattpad: no chapters found");
  await primeWattpadZip(storyId);
  return parts.map((p, i) => ({
    url: p.url?.startsWith("http") ? p.url : `https://www.wattpad.com/${p.id}`,
    title: p.title || `Chapter ${i + 1}`,
  }));
}

// ---------------- Fictioneer / cherrymist.cafe ----------------

/**
 * Parse a Fictioneer story page (e.g. cherrymist.cafe/story/SLUG/).
 * Chapter list lives in <ol class="chapter-group__list"> with <li._publish a>.
 * Fictioneer uses single-quoted href attributes, so we combine DOM + regex.
 */

// ---------------- ln.hako.vn / docln (Vietnamese light novels) ----------------

async function tocHako(url) {
  const doc = parseHtml(await getText(url));
  const out = [];
  doc
    .querySelectorAll(".chapter-name a, .list-chapters a, .chapter_list a, ul.list-chapters li a")
    .forEach((a) => {
      const href = a.getAttribute("href");
      if (!href) return;
      out.push({ url: absoluteUrl(url, href), title: (a.textContent || "").trim() });
    });
  return out;
}

async function bodyHako(url) {
  const html = await getText(url);
  // Protected chapters: #chapter-c-protected carries data-c (JSON array of
  // "NNNN<base64>" chunks), data-k (per-page key, in the clear) and data-s
  // (scheme). The site's own decoder: sort chunks by the numeric prefix,
  // base64-decode, then for xor_shuffle XOR each byte with the key's ASCII.
  const prot = html.match(/id="chapter-c-protected"[^>]*>/);
  if (prot) {
    const tag = prot[0];
    const attr = (n) => tag.match(new RegExp(`${n}="([^"]*)"`))?.[1];
    const scheme = attr('data-s') || '';
    const key = attr('data-k') || '';
    const rawC = attr('data-c');
    if (rawC) {
      try {
        const chunks = JSON.parse(rawC.replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
        const parts = chunks
          .slice()
          .sort((a, b) => parseInt(a.slice(0, 4), 10) - parseInt(b.slice(0, 4), 10))
          .map((c) => Buffer.from(c.slice(4), 'base64'));
        let text;
        if (scheme === 'xor_shuffle' && key) {
          text = parts.map((buf) => {
            const out = Buffer.alloc(buf.length);
            for (let i = 0; i < buf.length; i++) out[i] = buf[i] ^ key.charCodeAt(i % key.length);
            return out.toString('utf8');
          }).join('');
        } else if (scheme === 'base64_reverse') {
          text = Buffer.from(parts.map((b) => b.toString('binary')).join('').split('').reverse().join(''), 'base64').toString('utf8');
        } else {
          text = parts.map((b) => b.toString('utf8')).join('');
        }
        if (text && text.replace(/<[^>]+>/g, '').trim().length > 200) return `<div>${text}</div>`;
      } catch { /* fall through to selector extraction */ }
    }
  }
  return extractWithSelector(parseHtml(html), "#chapter-content, .long-text, .chapter-content");
}

// ---------------- kanunu8.com (努努书坊) ----------------

// ---------------- tianyabooks.com (天涯书库) ----------------

async function tocTianya(url) {
  const doc = parseHtml(await getText(url));
  const out = [];
  doc.querySelectorAll(".idx-list a, .mulu-list a").forEach((a) => {
    const href = a.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    out.push({ url: absoluteUrl(url, href), title: (a.textContent || "").trim() });
  });
  return out;
}

async function bodyTianya(url) {
  const doc = parseHtml(await getText(url));
  const container = doc.querySelector(".article") || doc.querySelector(".container");
  if (!container) return "";
  stripInside(container, "script, style, iframe, ins, .meta, .breadcrumb, .chapter-links, .ad-bottom");
  return container.innerHTML;
}

// ---------------- readthedrama.com ----------------

// ---------------- Body parsers ----------------

async function bodyFreeWebNovel(url) {
  return extractWithSelector(parseHtml(await getText(url)), "#article, .chapter-content, #chr-content");
}
async function bodyNovelFire(url) {
  return extractWithSelector(parseHtml(await getText(url)), "#content, .chapter-content");
}
async function bodyNovGo(url) {
  const doc = parseHtml(await getText(url));
  const container = doc.querySelector("#chapter-content, #chr-content");
  if (!container) return "";
  stripInside(container, "script, style, iframe, ins");
  return container.innerHTML;
}
async function bodyNovelBuddy(url) {
  return (await getJson(url))?.data?.chapter?.content || "";
}
async function bodySkynovels(url) {
  const m = String(url).match(/api\/chapters\/(\d+)/);
  if (!m) return "";
  const data = await getJson(
    `https://api.skynovels.net/api/chapters/${m[1]}`,
    15000
  );
  const ch = Array.isArray(data?.chapter) ? data.chapter[0] : data?.chapter;
  if (ch?.locked) return "";
  return (ch?.chp_content || "").trim();
}
async function bodyNovelArrow(url) {
  return (await getJson(url))?.item?.chapterInfo?.chapter_content || "";
}
async function bodyWattpad(url) {
  const partId = url.match(/wattpad\.com\/(\d+)/)?.[1];
  let html = partId ? (wattpadZipCache.get(partId)?.html || "") : "";
  if (!html && partId) {
    try {
      const json = await getJson(
        `https://www.wattpad.com/api/v3/story_parts/${partId}?fields=id,title,text`
      );
      if ((json?.text || "").trim().length > 20) html = json.text;
    } catch {
      /* fall through */
    }
  }
  if (!html) {
    html = extractWithSelector(
      parseHtml(await getText(url)),
      ".part-content, pre.part-content, [data-field='text']"
    );
  }
  if (!html) return "";

  // --- Sanitize for EPUB XML validity ---
  // 1. Remove social-share / footer sections that contain mailto: and tracking URLs
  const doc = parseHtml(`<div id="_wp_root">${html}</div>`);
  const root = doc.querySelector("#_wp_root");

  // Remove share/send buttons, report links, author profile badges, follow buttons, and promoted stories
  stripInside(root, [
    "figure.media-share",
    ".share-buttons",
    "[class*='share']",
    "[class*='social']",
    "a[href^='mailto:']",
    "a[href*='utm_source']",
    "a[href*='utm_medium']",
    ".report-story",
    ".author-info",
    ".follow-button",
    ".reading-widget",
    ".promoted-stories-container",
    ".left-rail",
    ".right-rail",
    "#sticky-nav",
    ".sidebar",
    ".share-tools",
    ".part-footer-actions",
    ".component-wrapper",
    ".carousel-indicators",
    ".social-icons-container",
    ".image-options-container",
    "a[href*='pinterest']",
    "a[href*='facebook.com/sharer']",
    "a[href*='twitter.com/intent']",
    "a[href*='tumblr.com']"
  ].join(", "));

  // 2. Fix bare & in all attribute values (& not followed by word chars + ;)
  //    Walk every element and re-encode href/src/action attrs
  const fixAmpersand = (val) =>
    val ? val.replace(/&(?![a-zA-Z#]\w{0,6};)/g, "&amp;") : val;

  root.querySelectorAll("[href], [src], [action], [data-url]").forEach((el) => {
    for (const attr of ["href", "src", "action", "data-url"]) {
      const v = el.getAttribute(attr);
      if (v) {
        let clean = fixAmpersand(v);
        clean = clean.replace(/"/g, "&quot;");
        el.setAttribute(attr, clean);
      }
    }
  });

  return sanitizeHtml(root.innerHTML);
}

/** Last-resort heuristic: the block element with the most paragraph text. */
// ---------------------------------------------------------------------------
// Differential chapter-selector detection. Page furniture (nav, header,
// footer, ads, sidebars) is IDENTICAL on every chapter page of a site;
// only the chapter content and the chapter title actually differ between
// two chapters. So: fetch two chapters, walk down from <body> always
// descending into the child that accounts for nearly all of the parent's
// differing text, and stop at the container where no single child
// dominates. That container IS the chapter content element, and the
// differing h1 is the title. No AI, no guessing from class names - the
// pages themselves vote. Results are cached per host (successes only).
// ---------------------------------------------------------------------------
const detectedSelectorCache = new Map(); // host -> { content, title }

function diffTextOf(el) {
  return (el?.textContent || "").replace(/\s+/g, " ").trim();
}

/** Words present in A but not in B - the "differing text" of a node. */
function diffWordCount(textA, textB) {
  const a = textA ? textA.split(" ") : [];
  if (!a.length) return 0;
  const setB = new Set(textB ? textB.split(" ") : []);
  let n = 0;
  for (const w of new Set(a)) if (!setB.has(w)) n++;
  return n;
}

function counterpartIn(childA, parentB) {
  if (!parentB) return null;
  const tag = childA.tagName?.toLowerCase() || "";
  if (!tag) return null;
  const sibs = [...parentB.children].filter((c) => c.tagName?.toLowerCase() === tag);
  if (!sibs.length) return null;
  const sibsA = [...childA.parentElement.children].filter((c) => c.tagName?.toLowerCase() === tag);
  const idx = sibsA.indexOf(childA);
  return sibs[Math.min(idx, sibs.length - 1)] || null;
}

function selectorForElement(el, doc) {
  const tag = el.tagName?.toLowerCase() || "div";
  const id = el.getAttribute?.("id") || "";
  if (id && /^[A-Za-z_][\w-]*$/.test(id)) {
    const sel = `#${id}`;
    try {
      if (doc.querySelector(sel)?.textContent === el.textContent) return sel;
    } catch {
      /* fall through */
    }
  }
  const classes = (el.getAttribute?.("class") || "").split(/\s+/).filter((c) => /^[A-Za-z_][\w-]*$/.test(c));
  for (const cls of classes) {
    const sel = `${tag}.${cls}`;
    try {
      if (doc.querySelector(sel)?.textContent === el.textContent) return sel;
    } catch {
      /* next class */
    }
  }
  const parts = [];
  let cur = el;
  while (cur && cur.tagName && cur.tagName.toLowerCase() !== "body") {
    const t = cur.tagName.toLowerCase();
    const parent = cur.parentElement;
    if (!parent) break;
    const sibs = [...parent.children].filter((c) => c.tagName === cur.tagName);
    parts.unshift(sibs.length > 1 ? `${t}:nth-of-type(${sibs.indexOf(cur) + 1})` : t);
    cur = parent;
  }
  return ["body", ...parts].join(" > ");
}

export async function detectChapterSelectors(urlA, urlB) {
  let host = "";
  try {
    host = new URL(urlA).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
  if (host && detectedSelectorCache.has(host)) return detectedSelectorCache.get(host);
  let result = null;
  try {
    const [htmlA, htmlB] = await Promise.all([
      smartGetText(urlA, 15000, 45000),
      smartGetText(urlB, 15000, 45000),
    ]);
    const docA = parseHtml(htmlA);
    const docB = parseHtml(htmlB);
    for (const doc of [docA, docB]) {
      doc.querySelectorAll("script, style, noscript, svg, template").forEach((n) => n.remove());
    }
    // Title: a differing h1 (then h2/h3) with short text.
    let title = "";
    for (const tag of ["h1", "h2", "h3"]) {
      const tA = docA.querySelector(tag);
      const tB = docB.querySelector(tag);
      const txtA = diffTextOf(tA);
      const txtB = diffTextOf(tB);
      if (tA && txtA && txtA !== txtB && txtA.length <= 200) {
        title = selectorForElement(tA, docA);
        break;
      }
    }
    // Content: descend from <body> into the child holding nearly all of
    // the parent's differing text; stop where no child dominates.
    let nodeA = docA.body;
    let nodeB = docB.body;
    for (let depth = 0; depth < 12 && nodeA && nodeB; depth++) {
      const kidsA = [...nodeA.children].filter((c) => c.tagName);
      if (!kidsA.length) break;
      const scored = kidsA
        .map((childA) => {
          const childB = counterpartIn(childA, nodeB);
          if (!childB) return null;
          return { childA, childB, diff: diffWordCount(diffTextOf(childA), diffTextOf(childB)), len: diffTextOf(childA).length };
        })
        .filter(Boolean);
      const total = scored.reduce((s, c) => s + c.diff, 0);
      if (!total) break;
      scored.sort((a, b) => b.diff - a.diff);
      const top = scored[0];
      // Share is measured against the PARENT's own differing text, not
      // the sum of the children's: word-set differences do not add up
      // linearly (a chrome word can differ in two children yet count once
      // in the parent), and the sum understated the dominant child on
      // table-layout pages, stalling the descent at <body>.
      const parentDiff = diffWordCount(diffTextOf(nodeA), diffTextOf(nodeB));
      if (top.diff < 0.7 * parentDiff || top.len < 300) break;
      nodeA = top.childA;
      nodeB = top.childB;
    }
    const content = nodeA && nodeA !== docA.body ? selectorForElement(nodeA, docA) : "";
    if (content) result = { content, title };
  } catch {
    result = null;
  }
  if (result && host) detectedSelectorCache.set(host, result);
  return result;
}

function bodyByDensity(doc) {
  let best = null;
  let bestScore = 0;
  const scored = [];
  const nodes = doc.querySelectorAll("div, article, section, main, td");
  nodes.forEach((el) => {
    const paras = el.querySelectorAll("p, br").length;
    const text = (el.textContent || "").trim();
    if (text.length < 400) return;
    const links = el.querySelectorAll("a").length;
    const linkText = [...el.querySelectorAll("a")].reduce(
      (n, a) => n + (a.textContent || "").length,
      0
    );
    // Penalise link-heavy blocks (nav / chapter lists), reward paragraphs.
    const score = text.length * (1 - Math.min(linkText / text.length, 0.9)) + paras * 40 - links * 20;
    scored.push({ el, score, textLen: text.length });
    if (score > bestScore) bestScore = score;
  });
  // Deepest/smallest node within 90% of best score: wrappers score high
  // by containing the chapter plus nav/comments; the chapter block
  // itself is nearly as dense but far smaller.
  const near = scored.filter((x) => x.score >= bestScore * 0.9);
  near.sort((a, b) => a.textLen - b.textLen);
  best = near[0]?.el || null;
  if (!best) return "";
  stripInside(best, "script, style, iframe, ins, nav, header, footer, form, .ads, .adsbygoogle, a[href*='utm_'], a[href^='mailto:']");
  return sanitizeHtml(best.innerHTML);
}

/**
 * Chapter body for any site without a hand-written parser: user selector first,
 * then the selectors extracted from that site's WebToEpub parser, common
 * container names, then AI-detected selectors, then a text-density heuristic.
 */
async function bodyGeneric(url, selector, out = null) {
  const win = (layer, html) => { if (out) out.layer = layer; return html; };
  let config = null;
  try {
    config = lookupSiteConfig(new URL(url).hostname);
  } catch {
    /* ignore */
  }
  const rawHtml = await smartGetText(url, 20000, 75000);
  const doc = parseHtml(rawHtml);
  const candidates = [
    ...(selector ? [selector] : []),
    ...(config?.content || []),
    "#chapter-content",
    ".chapter-content",
    "#chr-content",
    "#mw-content-text",
    "main",
    "#content",
    "div.entry-content",
    "div.post-content",
    "div.reading-content",
    "article",
    ".content",
  ];
  const good = (html) => html && html.replace(/<[^>]+>/g, "").trim().length >= 200;
  let weak = "";
  const configCount = (selector ? 1 : 0) + (config?.content?.length || 0);
  for (let i = 0; i < candidates.length; i++) {
    const sel = candidates[i];
    const html = extractWithSelector(doc, sel);
    if (good(html)) return win(i < configCount ? "config" : "generic", html);
    if (!weak && html && html.replace(/<[^>]+>/g, "").trim().length >= 20) weak = html;
  }

  // Nothing solid — let the AI work out the selectors for this host (cached),
  // then fall back to a text-density heuristic. The AI call is raced so a
  // hanging provider cannot stall the chapter pipeline.
  try {
    const ai = await Promise.race([
      aiContentSelectors(rawHtml, url),
      new Promise((r) => setTimeout(() => r(null), 20000)),
    ]);
    if (ai?.content) {
      const html = extractWithSelector(doc, ai.content);
      if (good(html) || (!weak && html)) {
        if (ai.remove) {
          try {
            const frag = parseHtml(`<div id="__ai">${html}</div>`);
            const root = frag.querySelector("#__ai");
            stripInside(root, ai.remove);
            return win("ai", root.innerHTML);
          } catch {
            return win("ai", html);
          }
        }
        if (good(html)) return win("ai", html);
        weak = weak || html;
      }
    }
  } catch (e) {
    console.warn("[fetcher] AI content fallback failed", e?.message || e);
  }

  const dense = bodyByDensity(doc);
  if (good(dense)) return win("density", dense);
  return win(weak ? "weak" : dense ? "density" : "failed", weak || dense || "");
}

// ---------------- Generic site table ----------------
//
// siteConfigs.json is generated from the ~380 vendored WebToEpub parsers
// (see scripts/generate-superset-configs.mjs + registry). Each entry maps a domain to the TOC
// link selectors and chapter-content selectors that parser uses, which lets the
// Node backend handle hundreds of sites without hand-porting every parser.

const SITE_CONFIGS = JSON.parse(
  fs.readFileSync(new URL("./siteConfigs.json", import.meta.url), "utf8")
);

/** Domain lookup that tolerates www./m. prefixes and sub-domains. */
export function lookupSiteConfig(hostname) {
  let host = String(hostname || "").toLowerCase().replace(/^www\./, "");
  if (SITE_CONFIGS[host]) return SITE_CONFIGS[host];
  if (SITE_CONFIGS[`www.${host}`]) return SITE_CONFIGS[`www.${host}`];
  const parts = host.split(".");
  for (let i = 1; i < parts.length - 1; i++) {
    const suffix = parts.slice(i).join(".");
    if (SITE_CONFIGS[suffix]) return SITE_CONFIGS[suffix];
  }
  return null;
}

// S1 (26 Dec 2026): supported set is separated from siteConfigs keys.
// Adding a config fallback entry must NOT promote a domain to supported
// (19 superset domains are unsupported, incl. premium webnovel.com).
// server/src/sites/supportedDomains.json is GENERATED from registry.json
// supported flags by scripts/sync-registry.mjs — do not edit by hand.
const SUPPORTED_DOMAINS = JSON.parse(
  fs.readFileSync(new URL("./sites/supportedDomains.json", import.meta.url), "utf8")
).domains;

/** Head list formerly inlined in supportedDomains(); kept as custom-host
 *  inventory for registry extraction (flags.head), not the supported set. */
const SUPPORTED_HEAD = [
    "freewebnovel.com",
    "novelfire.net",
    "novgo.me",
    "novelbuddy.com",
    "novelbuddy.me",
    "novelphoenix.com",
    "novelfreely.com",
    "truyenfull.live",
    "skynovels.net",
    "chireads.com",
    "novelfrance.fr",
    "xperimentalhamid.com",
    "webnovelonline.com",
    "crescentmoon.blog",
    "novelarrow.com",
    "novelfull.com",
    "novelfull.net",
    "wattpad.com",
    "snowytranslations.com",
    "honeyfeed.fm",
    "mtlnovel.me",
    "mtl-novel.com",
    "wntl.net",
    "novelnow.com",
];

/** Every domain the backend claims as supported (registry flag, 239). */
export function supportedDomains() {
  return [...SUPPORTED_DOMAINS].sort();
}

const NON_CHAPTER = /\/(login|register|signup|search|tag|genre|author|category|user|profile|contact|about|privacy|terms|feed|rss)\b/i;

/** Turns anchors matched by a config's TOC selectors into chapter entries. */
function collectTocLinks(doc, pageUrl, selectors) {
  const out = [];
  const seen = new Set();
  const origin = (() => {
    try {
      return new URL(pageUrl).origin;
    } catch {
      return "";
    }
  })();
  for (const sel of selectors) {
    let nodes;
    // Only append " a" when the selector doesn't already target links/options.
    const targetsLinks = /(^|[\s>+~])(a|option)\b|\ba\[|\boption\[/.test(sel);
    try {
      nodes = doc.querySelectorAll(targetsLinks ? sel : `${sel} a`);
    } catch {
      continue;
    }

    nodes.forEach((a) => {
      const href = a.getAttribute?.("href") || a.getAttribute?.("value");
      if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;
      const abs = absoluteUrl(pageUrl, href);
      if (origin && !abs.startsWith(origin)) return;
      if (NON_CHAPTER.test(abs) || seen.has(abs)) return;
      seen.add(abs);
      out.push({
        url: abs,
        title: (a.textContent || "").trim() || a.getAttribute?.("title") || "",
      });
    });
    if (out.length) break; // first selector that matches wins
  }
  return out;
}

const PAGINATION_SELECTORS = [
  ".pagination a[href]",
  ".paging a[href]",
  "ul.pager a[href]",
  ".page-nav a[href]",
  ".page-numbers a[href]",
  "a.page-numbers[href]",
  ".pages a[href]",
  ".pager a[href]",
  "nav.pagination a[href]",
  "[class*='pagination'] a[href]",
  "[class*='page-num'] a[href]",
  "select.listpage option[value]",
  "select#pagination option[value]",
].join(", ");

/** Extracts the page number encoded in a URL, or 0. */
function pageNumberOf(absUrl) {
  let u;
  try {
    u = new URL(absUrl);
  } catch {
    return 0;
  }
  const q =
    u.searchParams.get("page") ||
    u.searchParams.get("p") ||
    u.searchParams.get("pageNo") ||
    u.searchParams.get("pg");
  if (q && /^\d+$/.test(q)) return Number(q);
  const m =
    /\/page[/-](\d+)/i.exec(u.pathname) ||
    /[?&](?:page|p|pg)=(\d+)/i.exec(u.search) ||
    /[-_/]trang[-_/](\d+)/i.exec(u.pathname) ||
    /[-_](\d+)\.html?$/i.exec(u.pathname);
  return m ? Number(m[1]) : 0;
}

/** Builds the URL of page `n` from a template URL that already has a page marker. */
function pageUrlTemplate(sampleUrl, n) {
  const u = new URL(sampleUrl);
  for (const key of ["page", "p", "pageNo", "pg"]) {
    if (u.searchParams.has(key)) {
      u.searchParams.set(key, String(n));
      return u.href;
    }
  }
  if (/\/page[/-]\d+/i.test(u.pathname)) {
    u.pathname = u.pathname.replace(/\/page([/-])\d+/i, `/page$1${n}`);
    return u.href;
  }
  if (/[-_/]trang[-_/]\d+/i.test(u.pathname)) {
    u.pathname = u.pathname.replace(/([-_/]trang[-_/])\d+/i, `$1${n}`);
    return u.href;
  }
  u.searchParams.set("page", String(n));
  return u.href;
}

/**
 * Finds every extra TOC page. Handles query pagination (?page=2), path
 * pagination (/page/2, /trang-2), `<option>` page pickers, and "last page"
 * links that only expose the highest page number.
 */
function tocPageUrls(doc, pageUrl) {
  const urls = new Set();
  const explicit = [];
  let maxPage = 1;
  let template = null;

  let nodes = [];
  try {
    nodes = [...doc.querySelectorAll(PAGINATION_SELECTORS)];
  } catch {
    nodes = [];
  }

  for (const a of nodes) {
    const href = a.getAttribute("href") || a.getAttribute("value");
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) continue;
    const abs = absoluteUrl(pageUrl, href);
    const n = pageNumberOf(abs);
    if (n > 1) {
      explicit.push({ n, abs });
      if (!template) template = abs;
      if (n > maxPage) maxPage = n;
    }
    // Some sites put the page count only in the link text ("Last (37)").
    const textN = Number((a.textContent || "").replace(/[^\d]/g, ""));
    if (textN > maxPage && textN < 5000) maxPage = textN;
  }

  const base = template || pageUrl;
  for (let p = 2; p <= Math.min(maxPage, 300); p++) {
    try {
      urls.add(pageUrlTemplate(base, p));
    } catch {
      /* ignore malformed */
    }
  }
  // Keep any explicitly-linked page that the template didn't reproduce.
  explicit.forEach(({ abs }) => urls.add(abs));
  urls.delete(pageUrl);
  return [...urls];
}

// ---------------------------------------------------------------------------
// Generic-path helpers: quality scoring + a deterministic chapter-list
// heuristic. These run with no AI at all, so an unknown site still converts
// when the AI providers are down.
// ---------------------------------------------------------------------------
const CHAPTERISH_RE = /(chapter|chap|episode|ep|part|ch)[-_/ ]?\d+|\/c\d+[-_/]|\d+\.html?$/i;

// Site-utility links (log in, create account, edit, history, permanent
// link, mobile view...) form same-shaped clusters on article-style pages
// and must never be mistaken for a chapter list.
const UTILITY_URL_RE = /(title=Special:|title=User:|title=Help:|title=Wikipedia:|[\?&]action=(edit|history|info|protect|delete|move|watch|unwatch)|[\?&](oldid|returnto|mobileaction|printable|redlink|veaction)=|\/(log[-_]?in|log[-_]?out|register|sign[-_]?up|create[-_]?account|user\/login|account\/login)\b)/i;

function tocSetScore(items) {
  if (!items?.length) return 0;
  let chap = 0;
  let util = 0;
  for (const i of items) {
    if (CHAPTERISH_RE.test(i.url) || CHAPTERISH_RE.test(i.title || "")) chap++;
    if (UTILITY_URL_RE.test(i.url)) util++;
  }
  return items.length * 2 + chap - util * 3;
}

/** Order a link set by the chapter number in its URL/title when most of the
 *  set is numbered (fixes newest-first lists); otherwise keep page order. */
function sortChapterLinks(items) {
  const numOf = (i) => {
    const m =
      /(?:chapter|chap|episode|ep|part|ch)[-_/ ]?(\d+(?:\.\d+)?)/i.exec(i.url) ||
      /(?:chapter|chap|episode|ep|part)[-_/ ]?(\d+(?:\.\d+)?)/i.exec(i.title || "") ||
      /(\d+(?:\.\d+)?)\.html?$/i.exec(i.url) ||
      /[-_/](\d+(?:\.\d+)?)\/?$/.exec(new URL(i.url).pathname);
    return m ? parseFloat(m[1]) : null;
  };
  const decorated = items.map((item, idx) => ({ item, idx, n: numOf(item) }));
  const numberedItems = decorated.filter((d) => d.n !== null);
  const numbered = numberedItems.length;
  // Only reorder a newest-first (descending) list; ascending or
  // volume-reset lists keep page order.
  const descending = numbered >= 2 && numberedItems[0].n > numberedItems[numberedItems.length - 1].n;
  if (descending && numbered >= Math.max(3, items.length * 0.6)) {
    decorated.sort((a, b) => (a.n ?? Infinity) - (b.n ?? Infinity) || a.idx - b.idx);
    return decorated.map((d) => d.item);
  }
  return items;
}

/**
 * Deterministic TOC extraction: group every same-origin anchor by its URL
 * path template (digit runs collapsed). A book's chapter list is almost
 * always the largest template group whose links look like chapters and sit
 * under the book's own path. Returns [] when no group qualifies.
 */
function heuristicTocLinks(doc, pageUrl) {
  const all = collectTocLinks(doc, pageUrl, ["a[href]"]).filter((i) => !UTILITY_URL_RE.test(i.url));
  if (all.length < 3) return [];
  let slug = "";
  try {
    const segs = new URL(pageUrl).pathname.split("/").filter(Boolean);
    slug = segs.reduce((a, b) => (b.length > a.length ? b : a), "");
  } catch {
    /* ignore */
  }
  const groups = new Map();
  for (const item of all) {
    let path;
    try {
      path = new URL(item.url).pathname;
    } catch {
      continue;
    }
    const template = path.replace(/\d+/g, "#");
    if (!groups.has(template)) groups.set(template, []);
    groups.get(template).push(item);
  }
  let best = null;
  let desperate = null;
  for (const items of groups.values()) {
    if (items.length < 3) continue;
    const chap = items.filter((i) => CHAPTERISH_RE.test(i.url) || CHAPTERISH_RE.test(i.title || "")).length;
    const chapShare = chap / items.length;
    const prefixShare = slug
      ? items.filter((i) => i.url.includes(slug)).length / items.length
      : 0;
    const score = tocSetScore(items) * (0.35 + chapShare + prefixShare);
    if (chapShare >= 0.3 && (!desperate || score > desperate.score)) desperate = { items, score };
    // Qualified: mostly chapter-like, or mostly under the book's own path.
    if (chapShare >= 0.5 || prefixShare >= 0.5) {
      if (!best || score > best.score) best = { items, score };
    }
  }
  const winner = best || desperate;
  if (winner) return sortChapterLinks(winner.items);
  // Fallback: unique-slug chapters (story collections, unnumbered posts).
  // When no URL template repeats enough to form a cluster, a set of direct
  // children of the book's own path - same-origin links exactly one segment
  // below the book page, in document order - is the chapter list:
  // navigation lives elsewhere (root, parent, or sibling paths), so it
  // cannot pollute this set. Requires at least 5 such links making up at
  // least half of the page's links, so a page with a few stray same-path
  // links does not get a junk TOC.
  try {
    const bookPath = new URL(pageUrl).pathname.replace(/\/?$/, "/");
    if (bookPath.split("/").filter(Boolean).length >= 1) {
      const kids = all.filter((i) => {
        let p;
        try {
          p = new URL(i.url).pathname;
        } catch {
          return false;
        }
        if (!p.startsWith(bookPath)) return false;
        const rest = p.slice(bookPath.length);
        if (!rest || rest.includes("/")) return false;
        if (/\.(css|js|png|jpe?g|gif|svg|webp|ico|pdf|zip)$/i.test(rest)) return false;
        return (i.title || "").trim().length > 0;
      });
      const seen = new Set();
      const uniq = kids.filter((i) => {
        if (seen.has(i.url)) return false;
        seen.add(i.url);
        return true;
      });
      if (uniq.length >= 5 && uniq.length * 2 >= all.length) return uniq;
    }
  } catch {
    /* ignore */
  }
  return [];
}

/** TOC extraction driven purely by the generated config table. */
async function tocFromConfig(url, config, linkSelector, out = null) {
  const selectors = [
    ...(linkSelector ? [linkSelector] : []),
    ...(config?.toc || []),
    "ul.chapter-list a",
    ".chapter-list a",
    "#chapterlist a",
    "#list a",
    ".listchapter a",
    "#chapters a",
  ];
  // Many sites keep the chapter list on a dedicated sub-page rather than the
  // novel landing page, so try those variants when the landing page is weak.
  const clean = url.split(/[?#]/)[0].replace(/\/$/, "");
  const variants = [url];
  if (!/\/(chapters?|toc|chapter-list)$/i.test(clean)) {
    variants.push(`${clean}/chapters`, `${clean}/chapter-list`, `${clean}/toc`);
  }

  // Staged passes per page, best set wins: configured selectors, then the
  // deterministic heuristic, then AI-detected selectors, then (for the many
  // unknown sites that are WordPress-Madara) the Madara AJAX probe. A stage
  // only runs while the best set so far is weak, so known-good config sites
  // keep their exact old behaviour, and unknown sites always REACH the AI
  // stage instead of dying on a near-miss selector or a raw link sweep.
  let best = [];
  let bestDoc = null;
  let bestUrl = url;
  let winSelectors = selectors;
  // The generic path runs under a soft deadline: an unknown site must
  // resolve in tens of seconds, not the minutes the old serial variant +
  // pagination churn could take (the /api/toc endpoint races at 24s and
  // users read anything past ~45s as "never works").
  const deadline = Date.now() + 45_000;
  const timeLeft = () => deadline - Date.now();
  let bestLayer = null;
  const consider = (items, doc, pageUrl, sels, layer) => {
    if (items?.length && tocSetScore(items) > tocSetScore(best)) {
      best = items;
      bestDoc = doc;
      bestUrl = pageUrl;
      if (sels) winSelectors = sels;
      if (layer) bestLayer = layer;
    }
  };
  const STRONG = 10; // ~5 chapter-like links: good enough to stop digging

  for (const candidate of variants) {
    if (candidate !== url && timeLeft() <= 8_000) break;
    let html = "";
    let doc = null;
    try {
      // The landing page gets the full fetch treatment; sub-page variants
      // are speculative, so they run on a short leash.
      html = candidate === url ? await getText(candidate) : await smartGetText(candidate, 7000, 12000);
      doc = parseHtml(html);
    } catch {
      continue; // sub-page variant missing - try the next one
    }

    // 1. Configured / built-in selectors.
    consider(collectTocLinks(doc, candidate, selectors), doc, candidate, null, (linkSelector || config?.toc?.length) ? "config" : "generic");
    if (tocSetScore(best) >= STRONG) break;

    // 2. Deterministic heuristic (no AI needed).
    consider(heuristicTocLinks(doc, candidate), doc, candidate, null, "heuristic");
    if (tocSetScore(best) >= STRONG) break;

    // 3. AI-detected selectors for this host (cached per host in aiParser).
    // Raced: a provider walk over hanging models must not eat the budget.
    try {
      const ai = await Promise.race([
        aiTocSelectors(html, candidate),
        new Promise((r) => setTimeout(() => r(null), 20_000)),
      ]);
      if (ai?.toc?.length) {
        consider(collectTocLinks(doc, candidate, ai.toc), doc, candidate, [...ai.toc, ...selectors], "ai");
      }
    } catch (e) {
      console.warn("[fetcher] AI TOC fallback failed", e?.message || e);
    }
    if (tocSetScore(best) >= STRONG) break;

    // 4. Madara signature in the markup - the chapter list lives behind the
    // theme's AJAX endpoint, not in the static HTML.
    if (/wp-manga|madara|manga_id/i.test(html) && timeLeft() > 10_000) {
      try {
        const madara = await Promise.race([
          tocMadara(candidate),
          new Promise((r) => setTimeout(() => r([]), 25_000)),
        ]);
        consider(madara, doc, candidate, null, "madara");
      } catch {
        /* not actually Madara */
      }
      if (tocSetScore(best) >= STRONG) break;
    }
  }
  if (!bestDoc) return [];

  // Pagination merge from the winning page. Capped: the generic path used
  // to fan out to as many as 300 page fetches here.
  // The merge is NOT under the staging deadline: once a set has won, its
  // pagination is part of the answer, however many pages it spans. The
  // protections here are the page cap and a per-page deadline (the old
  // code could fan out to 300 unbounded fetches).
  const pages = tocPageUrls(bestDoc, bestUrl).slice(0, 60);
  if (pages.length) {
    const htmls = await mapPool(pages, 8, async (u) => {
      try {
        return await smartGetText(u, 12000, 30000);
      } catch {
        return "";
      }
    });
    const seen = new Set(best.map((r) => r.url));
    htmls.forEach((h) => {
      if (!h) return;
      for (const item of collectTocLinks(parseHtml(h), bestUrl, winSelectors)) {
        if (!seen.has(item.url)) {
          seen.add(item.url);
          best.push(item);
        }
      }
    });
  }
  // Final AI pass, only when AI is available: the default parser already
  // collected candidate chapter links, so hand THAT list to the model and
  // let it return only genuine chapter links. It runs only when the list
  // looks impure (some links are not chapter-shaped) and only on lists of
  // 2-400 links; a failed, timed-out or disabled AI leaves the default
  // result untouched. The filtered set is accepted only if it keeps at
  // least half the list, so a confused model cannot nuke a good list.
  // Impure = some link that is neither chapter-shaped nor under this
  // book's own URL stem (e.g. another book's chapter, which looks exactly
  // like a chapter to the regex). A pure list skips the AI call entirely.
  let slug = "";
  try {
    const segs = new URL(bestUrl).pathname.split("/").filter(Boolean);
    slug = segs.reduce((a, b) => (b.length > a.length ? b : a), "");
  } catch {
    /* ignore */
  }
  const impure = best.some(
    (i) =>
      (!CHAPTERISH_RE.test(i.url) && !CHAPTERISH_RE.test(i.title || "")) ||
      (slug && !i.url.includes(slug))
  );
  if (aiEnabled() && best.length >= 2 && best.length <= 400 && impure) {
    try {
      // Shrink what the model sees: fetch the FIRST candidate URL and
      // extract its links. Links common to the main page and that page
      // are site furniture (nav, home, series page) - drop them, and send
      // only the links unique to the main page to AI. If the reduction
      // leaves too little (e.g. the chapter page carries the full list),
      // fall back to the whole candidate list.
      const normUrl = (u) => String(u || "").split("#")[0].replace(/\/$/, "");
      let toFilter = best;
      let reduced = false;
      try {
        const firstHtml = await smartGetText(best[0].url, 8000, 12000);
        const firstLinks = collectTocLinks(parseHtml(firstHtml), best[0].url, ["a[href]"]);
        const firstSet = new Set(firstLinks.map((l) => normUrl(l.url)));
        const diff = best.filter((l) => !firstSet.has(normUrl(l.url)));
        if (diff.length >= 2) {
          toFilter = diff;
          reduced = true;
        }
      } catch {
        /* first-page fetch failed - send the whole list */
      }
      const filtered = await Promise.race([
        aiFilterChapterLinks(toFilter, bestUrl),
        new Promise((r) => setTimeout(() => r(null), 20000)),
      ]);
      if (filtered?.length && filtered.length >= Math.ceil(toFilter.length / 2)) {
        if (reduced) {
          // The subtraction also eats prev/next chapter links, which ARE
          // chapters: restore subtracted links that are chapter-shaped
          // and under this book's stem, in original order.
          const kept = new Set(filtered.map((l) => normUrl(l.url)));
          const subtracted = new Set(best.map((l) => normUrl(l.url)));
          for (const l of toFilter) subtracted.delete(normUrl(l.url));
          best = best.filter(
            (l) =>
              kept.has(normUrl(l.url)) ||
              (subtracted.has(normUrl(l.url)) &&
                (CHAPTERISH_RE.test(l.url) || CHAPTERISH_RE.test(l.title || "")) &&
                (!slug || l.url.includes(slug)))
          );
          recordTocAiFilter();
          console.warn(`[fetcher] AI chapter filter: ${toFilter.length} unique -> ${filtered.length} kept (+${best.length - filtered.length} prev/next restored) for ${bestUrl}`);
        } else {
          recordTocAiFilter();
          if (filtered.length !== best.length) {
            console.warn(`[fetcher] AI chapter filter: ${best.length} -> ${filtered.length} links for ${bestUrl}`);
          }
          best = filtered;
        }
      }
    } catch (e) {
      console.warn("[fetcher] AI chapter filter failed", e?.message || e);
    }
  }
  if (out) out.layer = best.length ? bestLayer : null;
  return sortChapterLinks(best);
}

// ---------------- Dedicated parsers for major sites ----------------
//
// These sites paginate their TOC or serve it from a JSON/AJAX endpoint, so the
// static selector table alone only ever sees the first page (or nothing).
// Ported from the matching WebToEpub parsers.

const textOf = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();

async function tryText(url) {
  try {
    return await getText(url);
  } catch {
    return "";
  }
}

/** Collect links from an HTML string with a selector, keeping order. */
function linksFrom(html, base, selector, titleSelector) {
  const out = [];
  if (!html) return out;
  parseHtml(html)
    .querySelectorAll(selector)
    .forEach((a) => {
      const href = a.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;
      const title = titleSelector ? textOf(a.querySelector(titleSelector)) || textOf(a) : textOf(a);
      out.push({ url: absoluteUrl(base, href), title });
    });
  return out;
}

function dedupeByUrl(items) {
  const seen = new Set();
  return items.filter((i) => i.url && !seen.has(i.url) && seen.add(i.url));
}

// --- ScribbleHub: TOC paginated with ?toc=N, newest first ---
async function tocScribbleHub(url) {
  const base = url.split("?")[0];
  const first = await getText(base);
  const total = parseInt(textOf(parseHtml(first).querySelector("span.cnt_toc")) || "0");
  let items = linksFrom(first, base, "a.toc_a");
  for (let page = 2; page <= (total ? Math.ceil(total / 15) + 1 : 60); page++) {
    if (total && items.length >= total) break;
    let more = [];
    for (let attempt = 0; attempt < 3 && !more.length; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 1500 * attempt));
      more = linksFrom(await tryText(`${base}?toc=${page}`), base, "a.toc_a");
    }
    if (!more.length) { if (!total) break; continue; }
    items = items.concat(more);
  }
  return dedupeByUrl(items).reverse();
}

// --- FanFiction.net / FictionPress: select#chap_select ---
async function tocFanFiction(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const select = doc.querySelector("select#chap_select");
  const storyId = url.match(/\/s\/(\d+)/)?.[1];
  const origin = new URL(url).origin;
  const slug = url.split("/").filter(Boolean).pop();
  if (!select || !storyId) {
    return [{ url, title: textOf(doc.querySelector("div#profile_top b")) || "Chapter 1" }];
  }
  return [...select.querySelectorAll("option")].map((o) => ({
    url: `${origin}/s/${storyId}/${o.getAttribute("value")}/${slug}`,
    title: textOf(o),
  }));
}

// --- Archive of Our Own: chapter index ---

// --- Parahumans (Worm): the /table-of-contents/ page links chapters in two
// URL styles — category paths for the early arcs
// (/category/stories-arcs-1-10/arc-1-gestation/1-01/) and dated permalinks
// for the rest (/2012/06/30/plague-12-2/). The generic link sweep only
// clusters one style and returns a small slice, so collect both, in
// document order, from the page's .entry-content.
async function tocParahumans(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const root = doc.querySelector(".entry-content") || doc;
  const seen = new Set();
  const out = [];
  root.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href") || "";
    let abs;
    try {
      abs = new URL(href, url).href;
    } catch {
      return;
    }
    if (!/parahumans\.wordpress\.com\/(category\/stories|20\d{2}\/)/.test(abs)) return;
    if (seen.has(abs)) return;
    seen.add(abs);
    const title =
      (a.textContent || "").replace(/\s+/g, " ").trim() ||
      abs.split("/").filter(Boolean).pop() ||
      "";
    out.push({ url: abs, title });
  });
  return out;
}

// --- LightNovelWorld family: /chapters?page=N ---
async function tocLightNovelWorld(url) {
  const base = url.split("?")[0].replace(/\/$/, "").replace(/\/chapters$/, "");
  const firstUrl = `${base}/chapters`;
  const html = await getText(firstUrl);
  const doc = parseHtml(html);
  const pick = (h) => linksFrom(h, firstUrl, "ul.chapter-list a", ".chapter-title");
  let items = pick(html);
  const maxPage = [...doc.querySelectorAll(".pagination a[href*='page=']")]
    .map((a) => parseInt(new URL(absoluteUrl(firstUrl, a.getAttribute("href"))).searchParams.get("page") || "0"))
    .reduce((a, b) => Math.max(a, b), 1);
  if (maxPage > 1) {
    const urls = [];
    for (let p = 2; p <= Math.min(maxPage, 400); p++) urls.push(`${firstUrl}?page=${p}`);
    const htmls = await fetchPagesComplete(urls, 4, (u) => getText(u));
    htmls.forEach((h) => h && items.push(...pick(h)));
  }
  return dedupeByUrl(items);
}

// --- Ranobes: /chapters/<id>/ with page/N/ pagination, newest first ---
async function tocRanobes(url) {
  // Book pages (/ranobe/{id}-{slug}.html) 404 on the plain fetch route, but
  // the chapter index is addressable directly: /chapters/{slug}/.
  let tocUrl = null;
  const bookM = new URL(url).pathname.match(/\/ranobe\/\d+-([a-z0-9-]+)\.html$/i);
  if (bookM) tocUrl = `${new URL(url).origin}/chapters/${bookM[1]}/`;
  let html = '';
  if (!tocUrl) {
    html = await getText(url);
    const doc = parseHtml(html);
    tocUrl =
      doc.querySelector("div.r-fullstory-chapters-foot a[href*='/chapters/']")?.getAttribute("href") ||
      doc.querySelector("a[href*='/chapters/']")?.getAttribute("href");
    if (!tocUrl) {
      return linksFrom(html, url, "ul.chapters-scroll-list a", ".title").reverse();
    }
  }
  tocUrl = absoluteUrl(url, tocUrl).replace(/\/$/, "") + "/";
  const tocHtml = await getText(tocUrl);
  const pagesCount =
    parseInt(tocHtml.match(/"pages_count"\s*:\s*(\d+)/)?.[1] || "0") ||
    [...parseHtml(tocHtml).querySelectorAll(".pages a")]
      .map((a) => parseInt(textOf(a)))
      .filter((n) => !isNaN(n))
      .reduce((a, b) => Math.max(a, b), 1);
  const pick = (h) => linksFrom(h, tocUrl, "div#dle-content a[title], .cat_line a, ul.chapters-scroll-list a");
  let items = pick(tocHtml);
  for (let p = 2; p <= Math.min(Math.max(pagesCount, 1), 400); p++) {
    const h = await retryTocPage(() => getText(`${tocUrl}page/${p}/`), items.length);
    if (!h) break;
    const more = pick(h);
    if (!more.length) {
      if (p < pagesCount) throw new Error(`Incomplete chapter list: page ${p} of ${pagesCount} came back empty — please try again`);
      break;
    }
    items = items.concat(more);
  }
  return dedupeByUrl(items).reverse();
}

// --- Madara (WordPress manga/novel theme) family: admin-ajax chapter list ---
async function tocMadara(url) {
  const base = url.split("?")[0].replace(/\/$/, "") + "/";
  const origin = new URL(url).origin;
  const pick = (h) => {
    const free = linksFrom(h, base, "li.wp-manga-chapter a:not([title])");
    return free.length ? free : linksFrom(h, base, "li.wp-manga-chapter a");
  };
  // 1. Modern theme: AJAX endpoint on the series URL. Some themes serve the
  // chapter list only to POST — a GET returns the book page itself (which
  // has no chapter list), so fall back to POST when GET yields nothing.
  let items = [];
  const ajaxUrl = `${base}ajax/chapters/`;
  try {
    const res = await httpGet(ajaxUrl, { "X-Requested-With": "XMLHttpRequest" });
    items = pick(await res.text());
  } catch {
    /* fall through */
  }
  if (!items.length) {
    for (const proxy of PROXIES) {
      try {
        const res = await fetch(buildUrl(proxy, ajaxUrl), {
          method: "POST",
          headers: { ...DEFAULT_HEADERS, "X-Requested-With": "XMLHttpRequest" },
          signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) continue;
        const frag = await res.text();
        items = pick(frag);
        if (!items.length) continue;
        // Paginated variant (e.g. novelnice): the fragment announces
        // "Page 1 of N" and serves the remaining newest-first blocks via
        // POST ?t={page}. Merge them all before the caller's reverse.
        let totalPages = parseInt(frag.match(/Page\s*1\s*of\s*(\d+)/i)?.[1] || '1', 10);
        for (const m of frag.matchAll(/data-page="(\d+)"/g)) totalPages = Math.max(totalPages, parseInt(m[1], 10));
        for (let p = 2; p <= Math.min(totalPages, 60); p++) {
          try {
            const r2 = await fetch(buildUrl(proxy, `${ajaxUrl}?t=${p}`), {
              method: "POST",
              headers: { ...DEFAULT_HEADERS, "X-Requested-With": "XMLHttpRequest" },
              signal: AbortSignal.timeout(30000),
            });
            const more = pick(await r2.text());
            if (!more.length) throw new Error("empty page");
            items = items.concat(more);
          } catch (e) {
            if (p < totalPages) throw new Error(`Incomplete chapter list: page ${p} of ${totalPages} could not be loaded — please try again`);
            break;
          }
        }
        if (items.length) break;
      } catch {
        /* try next route */
      }
    }
  }
  // 2. Older theme: admin-ajax with the numeric post id.
  if (!items.length) {
    const html = await getText(base);
    items = pick(html);
    if (!items.length) {
      const postId = html.match(/manga_id["'\s:=]+(\d+)/)?.[1] || html.match(/postid-(\d+)/)?.[1];
      if (postId) {
        try {
          const res = await fetch(`${origin}/wp-admin/admin-ajax.php`, {
            method: "POST",
            headers: {
              ...DEFAULT_HEADERS,
              "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
              "X-Requested-With": "XMLHttpRequest",
            },
            body: `action=manga_get_chapters&manga=${postId}`,
          });
          items = pick(await res.text());
        } catch {
          /* ignore */
        }
      }
    }
  }
  return dedupeByUrl(items).reverse();
}

// --- ReadNovelFull family (novelfull clones with an AJAX chapter archive) ---
async function tocReadNovelFull(url) {
  const html = await getText(url);
  const origin = new URL(url).origin;
  let items = linksFrom(html, url, "ul.list-chapter a, .list-chapter a");
  // The book page embeds only the first page of chapters (~30); the archive
  // endpoint returns the complete list. Prefer it whenever it has more.
  const novelId =
    html.match(/data-novel-id=["'](\d+)["']/)?.[1] || html.match(/novelId["'\s:=]+(\d+)/)?.[1];
  if (novelId) {
    const ajax = await tryText(`${origin}/ajax/chapter-archive?novelId=${novelId}`);
    if (ajax) {
      const ajaxItems = linksFrom(ajax, origin, "a[href]").filter((i) =>
        i.url.includes("/chapter-")
      );
      if (ajaxItems.length > items.length) items = ajaxItems;
    }
  }
  return dedupeByUrl(items);
}

// --- Webnovel (Qidian International): the /catalog page holds every chapter ---
async function tocWebnovel(url) {
  const catalog = url
    .replace(/(\/book\/(?:.*?_)?\d+\b).*/, "$1/catalog")
    .replace(/(\/comic\/(?:.*?_)?\d+\b).*/, "$1/catalog");
  const html = await getText(catalog);
  let items = linksFrom(html, catalog, "ul.content-list a[href], div.volume-item ol a[href]");
  if (!items.length) items = linksFrom(html, catalog, "a[href*='/book/'][href*='_']");
  return dedupeByUrl(items);
}

// --- NovelCool: .chp-item a — all chapters on one page, reverse order ---
// Since ~21 Dec 2026 the site server-side rewrites chapter hrefs to ad
// redirects (mechanismexplained.com/go/rds/...) on every egress we have
// (Heroku, both peers, Firecrawl), so the TOC anchors carry no real URLs.
// The latest-chapter link survives, and each chapter page embeds clean
// pre_page/next_page JS vars — so walk the prev chain from the latest
// chapter. Sequential by necessity; capped to bound TOC time.
async function tocNovelCool(url) {
  const base = url.split('?')[0].replace(/\/$/, '').replace(/\/chapter\/.*$/, '');
  const html = await getText(base);
  const doc = parseHtml(html);
  const out = [];
  const titles = [];
  doc.querySelectorAll('.chp-item a[href]').forEach(a => {
    const title = a.getAttribute('title') || textOf(a.querySelector('.chapter-item-title')) || textOf(a);
    if (title) titles.push(title.trim());
    const href = a.getAttribute('href');
    if (!href || !href.includes('/chapter/')) return;
    out.push({ url: absoluteUrl(base, href), title });
  });
  if (out.length) return out.reverse(); // site shows newest-first
  // Ad-wrapped hrefs: anchor on the surviving latest-chapter link and
  // walk pre_page vars backwards.
  const anchor = html.match(/href="(https?:\/\/[^"]*novelcool\.com\/chapter\/[^"]+\/\d+\.html)"/);
  if (!anchor) return [];
  const chain = [anchor[1]];
  const seen = new Set(chain);
  let current = anchor[1];
  for (let i = 0; i < 2000; i++) {
    let page;
    page = await retryTocPage(() => getText(current), chain.length - 1);
    if (!page) break;
    const m = page.match(/pre_page\s*=\s*"(https?:\/\/[^"]*novelcool\.com\/chapter\/[^"]+\/\d+\.html)"/);
    if (!m || seen.has(m[1])) break;
    chain.push(m[1]);
    seen.add(m[1]);
    current = m[1];
  }
  chain.reverse();
  const orderedTitles = titles.reverse();
  return chain.map((u, i) => ({
    url: u,
    title: orderedTitles.length === chain.length
      ? orderedTitles[i]
      : decodeURIComponent(u.split('/').slice(-2)[0]).replace(/-/g, ' '),
  }));
}

// NovelCool chapters paginate: next_page points at {id}-2.html, -3.html…
// for the same chapter. Merge all pages or every chapter is truncated.
async function bodyNovelCool(url) {
  const parts = [];
  let current = url;
  const seen = new Set();
  for (let i = 0; i < 10 && current && !seen.has(current); i++) {
    seen.add(current);
    const rawHtml = await smartGetText(current, 20000, 75000);
    const html = extractChapterFromHtml(rawHtml, current, "novelcool", "");
    if (html) parts.push(html);
    const m = rawHtml.match(/next_page\s*=\s*"(https?:\/\/[^"]*novelcool\.com\/chapter\/[^"]+\/\d+-\d+\.html)"/);
    current = m ? m[1] : null;
  }
  return parts.join("\n");
}

// --- AllNovelFull: ul.list-chapter a — all chapters on one page ---
async function tocAllNovelFull(url) {
  const base = url.split('?')[0].replace(/\/$/, '');
  const html = await getText(base);
  const out = [];
  parseHtml(html).querySelectorAll('#list-chapter a[href], ul.list-chapter a[href]').forEach(a => {
    const href = a.getAttribute('href');
    if (href) out.push({ url: absoluteUrl(base, href), title: textOf(a) });
  });
  return dedupeByUrl(out);
}

// --- Syosetu (ncode.syosetu.com): episode list on TOC page ---
// Paginated: the TOC lists 100 episodes per page (?p=2, ?p=3, …).
// Fetching only page 1 capped every book at 100 chapters (seen
// on production 2026-11-01: Re:Zero showed 100 of 799) — so walk
// pages until one yields no new episode links (max 50 pages,
// matching the Translate Me Space's dedicated adapter).
async function tocSyosetuPages(origin, ncode) {
  const out = [];
  const seen = new Set();
  for (let p = 1; p <= 50; p++) {
    const pageUrl = p === 1 ? `${origin}/${ncode}/` : `${origin}/${ncode}/?p=${p}`;
    let html;
    try {
      html = await getText(pageUrl);
    } catch (e) {
      // Past the last page Syosetu answers 404 (e.g. ?p=9 for a
      // 799-chapter book): that ends the list, it must not throw
      // away the chapters already collected. A page-1 failure is
      // a genuine TOC failure, so it still throws.
      if (p === 1) throw e;
      break;
    }
    const doc = parseHtml(html);
    let added = 0;
    const push = (a) => {
      const href = a.getAttribute('href');
      if (!href) return;
      const url = absoluteUrl(origin, href);
      if (seen.has(url)) return;
      seen.add(url);
      out.push({ url, title: textOf(a) });
      added++;
    };
    // New design (2024+): .p-eplist__subtitle
    doc.querySelectorAll('a.p-eplist__subtitle[href]').forEach(push);
    if (!added) {
      // Old design: dd.subtitle > a
      doc.querySelectorAll('dl.novel_sublist2 dd.subtitle a, dl.novel_sublist a').forEach(push);
    }
    if (!added) break;
  }
  return out;
}

async function tocSyosetu(url) {
  const u = new URL(url);
  const ncode = u.pathname.split('/').filter(Boolean)[0];
  return tocSyosetuPages('https://ncode.syosetu.com', ncode);
}

// --- Novel18 (adult syosetu, same structure) ---
async function tocNovel18(url) {
  const u = new URL(url);
  const ncode = u.pathname.split('/').filter(Boolean)[0];
  return tocSyosetuPages('https://novel18.syosetu.com', ncode);
}

// --- Kakuyomu (kakuyomu.jp): JSON in __NEXT_DATA__ ---
async function tocKakuyomu(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  try {
    const nd = doc.querySelector('script#__NEXT_DATA__')?.textContent;
    if (nd) {
      const data = JSON.parse(nd);
      const work = Object.values(data?.props?.pageProps?.__APOLLO_STATE__ || {})
        .find(v => v?.__typename === 'Work');
      const episodes = Object.values(data?.props?.pageProps?.__APOLLO_STATE__ || {})
        .filter(v => v?.__typename === 'Episode' && v?.title);
      const workId = url.match(/works\/(\d+)/)?.[1];
      return episodes.map(e => ({
        url: `https://kakuyomu.jp/works/${workId}/episodes/${e.id?.split(':').pop() || e.id}`,
        title: e.title || ''
      }));
    }
  } catch {}
  // Fallback: scrape episode links
  return linksFrom(html, url, 'a[href*="/episodes/"]');
}

// --- XenForo threadmarks (SpaceBattles, althistory.com, alternatehistory.com) ---
// Threadmark index: <thread>/threadmarks, 25/page. ?per_page=200 is
// honored (cap 200), so fetch that first, then walk ?page=N past 200.
// Only real threadmark links are kept (href must contain /threads/ AND
// post-): the .structItem-title selector also catches award-badge links
// (e.g. /awards/award/13/) on some threads. Chapter URLs keep their
// #post-N fragment — bodyXenForo uses it to target the exact post.
async function tocXenForo(url) {
  const u = new URL(url);
  const base = u.origin;
  // Thread segment is "{slug}.{id}" or a bare "{id}" (both forms occur in
  // the wild; XenForo serves the threadmark index under either).
  const threadMatch = u.pathname.match(/^(.*\/threads\/[^/]+)/);
  const seg = threadMatch ? threadMatch[1].split("/").pop() : "";
  if (!threadMatch || (!/^\d+$/.test(seg) && !/\.\d+$/.test(seg))) {
    throw new Error("XenForo: no thread id in URL");
  }
  // The threadmark index hangs off the thread path itself; deriving it from
  // the input URL keeps any path prefix (e.g. alternatehistory.com/forum).
  const readerUrl = `${base}${threadMatch[1]}/threadmarks`;
  const byPost = new Map();
  const collect = (html) => {
    let added = 0;
    parseHtml(html)
      .querySelectorAll(".structItem--threadmark .structItem-title a[href]")
      .forEach((a) => {
        const href = absoluteUrl(readerUrl, a.getAttribute("href") || "");
        if (!href.includes("/threads/") || !href.includes("post-")) return;
        const pm = href.match(/post-(\d+)/);
        if (!pm || byPost.has(pm[1])) return;
        byPost.set(pm[1], { url: href, title: textOf(a) || `Post ${pm[1]}` });
        added++;
      });
    return added;
  };
  // First page at per_page=200 covers threads up to 200 threadmarks.
  let page = 1;
  let added = collect(await getText(`${readerUrl}?per_page=200`));
  // Past 200, walk per_page=200 pages until one adds nothing new.
  while (added >= 200) {
    page++;
    if (page > 50) break; // sanity cap: 10,000 threadmarks
    added = collect(await getText(`${readerUrl}?per_page=200&page=${page}`));
    if (!added) break;
  }
  if (!byPost.size) throw new Error("XenForo: no threadmarks found");
  return [...byPost.values()];
}

// Chapter body: target the exact post the threadmark points at. A thread
// page holds 16–25 posts, so first-match .bbWrapper returns the WRONG post
// (the previous chapter, an OP notice, or a commenter post) most of the
// time. Never fall back to first .bbWrapper — fail honestly instead.
async function bodyXenForo(chapterUrl) {
  const pm = String(chapterUrl).match(/post-(\d+)/);
  if (!pm) throw new Error("XenForo: no post id in chapter URL");
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const html = extractWithSelector(doc, `#js-post-${pm[1]} .bbWrapper`);
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error(`XenForo: post ${pm[1]} not found on the thread page`);
  }
  return html;
}

// --- CreativeNovels: chapter list AJAX ---
async function tocCreativeNovels(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const postId = html.match(/"postId":(\d+)/)?.[1] ||
    doc.querySelector('[data-post-id]')?.getAttribute('data-post-id');
  if (!postId) {
    return linksFrom(html, url, '.lcp_catlist a[href], .chapter-list a[href]');
  }
  const origin = new URL(url).origin;
  const ajaxHtml = await tryText(`${origin}/wp-admin/admin-ajax.php?action=lcp_category&catid=${postId}&order=ASC`);
  return linksFrom(ajaxHtml || html, url, 'a[href]').filter(i => /chapter|chap|ch[-_]?\d/i.test(i.url));
}

// --- NovelHi / NovelGate family: /ajax/chapter-archive ---
async function tocNovelHi(url) {
  const html = await getText(url);
  const origin = new URL(url).origin;
  const novelId = html.match(/data-novel-id=["'](\d+)["']/)?.[1] ||
    html.match(/novelId["'\s:=]+(\d+)/)?.[1];
  if (novelId) {
    const ajaxHtml = await tryText(`${origin}/ajax/chapter-archive?novelId=${novelId}`);
    const items = linksFrom(ajaxHtml, origin, 'a[href]');
    if (items.length) return items;
  }
  return linksFrom(html, url, 'ul.list-chapter a, .list-chapter a, #chapter-list a');
}

// --- NovelUpdatesForums / Translated Scans: WordPress-based scanlation groups ---
async function tocWordPressList(url) {
  const html = await getText(url);
  const origin = new URL(url).origin;
  // Try WP REST API
  const slug = new URL(url).pathname.split('/').filter(Boolean).pop();
  try {
    const json = await getJson(`${origin}/wp-json/wp/v2/posts?categories_name=${slug}&per_page=100&orderby=date&order=asc`);
    if (Array.isArray(json) && json.length) {
      return json.map(p => ({ url: p.link, title: p.title?.rendered || p.slug }));
    }
  } catch {}
  return linksFrom(html, url, '.entry-content a[href], .post-content a[href]')
    .filter(i => /chapter|chap|ch[-_]?\d|episode|part[-_]?\d/i.test(i.title + i.url));
}

// --- WattpadStory (mobile): use existing wattpad parser but handle /story/ URL ---
async function tocWattpadStory(url) {
  // Normalize /story/ URL to standard format then delegate
  const normalized = url.replace('/story/', '/w/');
  return tocWattpad(normalized);
}

// --- NovelOnlineFull / similar aggregators with standard HTML list ---
async function tocNovelOnlineFull(url) {
  const base = url.split('?')[0].replace(/\/$/, '');
  const html = await getText(base);
  const out = [];
  parseHtml(html).querySelectorAll('#list-chapter a[href], ul.list-chapter a[href], .list-chapter a[href]').forEach(a => {
    const href = a.getAttribute('href');
    if (href) out.push({ url: absoluteUrl(base, href), title: textOf(a) });
  });
  return dedupeByUrl(out);
}

// --- JJ Wuxia Comics (jjwxc.net): Chinese fiction (GBK-encoded server, proxies transcode to UTF-8) ---
async function tocJjwxc(url) {
  const novelId = new URL(url).searchParams.get('novelid') || url.match(/novelid=(\d+)/)?.[1];
  if (!novelId) return [];
  const tocUrl = `https://www.jjwxc.net/onebook.php?novelid=${novelId}`;
  // getText() uses the Content-Type charset (gb2312 direct, utf-8 via proxy) — both work correctly
  const html = await getText(tocUrl);
  const origin = 'https://www.jjwxc.net';
  const doc = parseHtml(html);
  const out = [];
  doc.querySelectorAll('a[href*="chapterid="]').forEach(a => {
    const href = a.getAttribute('href');
    if (href.includes('report')) return;
    const title = (a.textContent || '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
    if (href && title) out.push({ url: absoluteUrl(origin, href), title });
  });
  return dedupeByUrl(out);
}

// --- Pixiv Novel (novel.pixiv.net): series API ---
async function tocPixivNovel(url) {
  const seriesId = url.match(/series\/(\d+)/)?.[1];
  const workId = url.match(/works\/(\d+)/)?.[1];
  if (seriesId) {
    // Fetch series chapter list via AJAX API
    const json = await getJson(
      `https://www.pixiv.net/ajax/novel/series/${seriesId}/content_titles?last_order=0&order_by=asc`
    );
    const works = json?.body?.page?.series || [];
    if (works.length) {
      return works.map(w => ({
        url: `https://novel.pixiv.net/works/${w.id}`,
        title: w.title || `Chapter ${w.series?.contentOrder || ''}`
      }));
    }
  }
  if (workId) {
    // Single work — check if part of a series
    try {
      const json = await getJson(`https://www.pixiv.net/ajax/novel/${workId}`);
      const sid = json?.body?.seriesNavData?.seriesId;
      if (sid) return tocPixivNovel(`https://novel.pixiv.net/series/${sid}`);
      return [{ url, title: json?.body?.title || 'Chapter 1' }];
    } catch {}
  }
  return linksFrom(await tryText(url), url, 'a[href*="/works/"], a[href*="/series/"]');
}

// --- StoriesOnline.net: numeric chapter TOC ---
async function tocStoriesOnline(url) {
  const storyId = url.match(/\/s\/(\d+)/)?.[1];
  if (!storyId) return [];
  const tocUrl = `https://storiesonline.net/s/${storyId}`;
  const html = await getText(tocUrl);
  const out = [];
  parseHtml(html).querySelectorAll('a[href*="/s/' + storyId + '/"]').forEach(a => {
    const href = a.getAttribute('href');
    if (href && /\/s\/\d+\/\d+/.test(href)) {
      out.push({ url: absoluteUrl('https://storiesonline.net', href), title: textOf(a) });
    }
  });
  return dedupeByUrl(out);
}

// --- FicWad: list of stories for an author / story chapters ---
async function tocFicwad(url) {
  const html = await getText(url);
  const origin = 'https://ficwad.com';
  // Story page: /story/XXXX — chapters listed in .chapter_list
  const chaps = linksFrom(html, origin, '.chapter_list a[href], .chapters a[href], a[href*="/story/"]');
  if (chaps.length > 1) return dedupeByUrl(chaps);
  // Author page: /a/XXXX — list all their stories
  return linksFrom(html, origin, 'a[href*="/story/"]').filter(i => !/author/.test(i.url));
}

// --- WuxiaWorld.eu (Next.js): the book page's __NEXT_DATA__ carries the first
// 100 TOC items plus the page ranges; the remaining pages come from the
// /_next/data/<buildId>/novel/<slug>.json?page=N routes. Chapter pages live at
// /chapter/<slug>-<number> and server-render their text into #chapter-content.
async function tocWuxiaWorldEu(startUrl) {
  const u = new URL(startUrl);
  const slug = (u.pathname.match(/\/novel\/([^/?#]+)/) || [])[1];
  if (!slug) return [];
  const doc = parseHtml(await getText(startUrl));
  const ndText = doc.querySelector("script#__NEXT_DATA__")?.textContent;
  if (!ndText) return [];
  let nd;
  try { nd = JSON.parse(ndText); } catch { return []; }
  const pp = nd?.props?.pageProps || {};
  const buildId = nd?.buildId;
  const pages = Array.isArray(pp?.toc?.ranges) ? pp.toc.ranges.length : 1;
  const byNumber = new Map();
  const addItems = (items) => {
    for (const it of items || []) {
      const n = Number(it?.number);
      if (!Number.isFinite(n) || n <= 0 || byNumber.has(n)) continue;
      byNumber.set(n, {
        title: String(it?.title || `Chapter ${n}`).trim(),
        url: `${u.origin}/chapter/${slug}-${n}`,
      });
    }
  };
  addItems(pp?.toc?.items);
  if (buildId && pages > 1) {
    const rest = [];
    for (let p = 2; p <= Math.min(pages, 400); p++) rest.push(p);
    for (let i = 0; i < rest.length; i += 6) {
      await Promise.all(rest.slice(i, i + 6).map(async (p) => {
        try {
          const j = JSON.parse(await getText(`${u.origin}/_next/data/${buildId}/novel/${slug}.json?page=${p}`));
          addItems(j?.pageProps?.toc?.items);
        } catch { /* keep the pages that did load */ }
      }));
    }
  }
  return [...byNumber.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

// --- Baka-Tsuki (MediaWiki): a series page links its chapter subpages
// "<Series>:Volume<N>_<Part>" in reading order inside .mw-parser-output.
// The compiled ":Volume_N" full-text pages and illustration/registration
// subpages are excluded; without this the generic sweep drowns in wiki links.
async function tocBakaTsuki(startUrl) {
  const u = new URL(startUrl);
  const series = (u.searchParams.get("title") || "").trim();
  if (!series) return [];
  const doc = parseHtml(await getText(startUrl));
  const root = doc.querySelector(".mw-parser-output") || doc;
  const seen = new Set();
  const out = [];
  root.querySelectorAll("a[href]").forEach((a) => {
    // Routes that come back through a rewriting proxy carry proxy-wrapped
    // hrefs; unwrap before matching (the decoded target also has "&amp;"
    // from the proxy's double-encoding normalized by the URL parser below).
    const href = unwrapProxyUrl(a.getAttribute("href") || "").replace(/&amp;/g, "&");
    if (!href.includes("index.php?title=")) return;
    let abs, t;
    try {
      const x = new URL(href, u.origin);
      if (x.searchParams.has("action")) return;
      t = x.searchParams.get("title") || "";
      abs = x.href;
    } catch { return; }
    if (!t.startsWith(series + ":")) return;
    if (/:Volume_?\d+$/.test(t)) return; // compiled full-text page duplicates its chapters
    if (/Illustrations|Registration|Guideline/i.test(t)) return;
    const label = (a.textContent || "").trim();
    if (/^full text$/i.test(label)) return;
    if (seen.has(abs)) return;
    seen.add(abs);
    const sub = t.slice(series.length + 1);
    const vm = sub.match(/^Volume_?(\d+)_(.+)$/);
    const title = vm
      ? `Volume ${vm[1]} – ${label || vm[2].replace(/_/g, " ")}`
      : (label || sub.replace(/_/g, " "));
    out.push({ title, url: abs });
  });
  return out;
}

// --- Alphapolis (alphapolis.co.jp): the work page embeds its full episode
// list as JSON ("episodes":[{episodeNo,url,mainTitle,dispOrder,isPublic}]).
// Episode pages render their text into div#novelBody (see body selectors).
async function tocAlphapolis(startUrl) {
  const html = await getText(startUrl);
  const i = html.indexOf('"episodes":');
  if (i < 0) return [];
  const start = html.indexOf('[', i);
  if (start < 0) return [];
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let j = start; j < html.length; j++) {
    const c = html[j];
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === '[') depth++;
    else if (c === ']') { depth--; if (depth === 0) { end = j; break; } }
  }
  if (end < 0) return [];
  let eps;
  try { eps = JSON.parse(html.slice(start, end + 1)); } catch { return []; }
  const origin = new URL(startUrl).origin;
  return eps
    .filter((e) => e && e.isPublic !== false && e.url)
    .sort((a, b) => (a.dispOrder || 0) - (b.dispOrder || 0))
    .map((e) => ({ title: String(e.mainTitle || `Episode ${e.episodeNo || ''}`).trim(), url: absoluteUrl(origin, e.url) }));
}

// Regex anchor extraction for pages whose markup breaks the DOM parser
// (linkedom returns an empty tree on some large/malformed documents, e.g.
// nested <body> tags in AJAX archive fragments).
function regexLinks(html, base, hrefRe) {
  const out = [];
  for (const m of html.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/g)) {
    const rawHref = m[1].replace(/&amp;/g, '&').replace(/&#038;/g, '&').replace(/&quot;/g, '"');
    const url = absoluteUrl(base, unwrapProxyUrl(rawHref));
    if (!hrefRe.test(url)) continue;
    const title = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    out.push({ url, title });
  }
  return out;
}

// --- Libread (libread.com, FreeWebNovel-family layout): the book page
// server-renders range 1 (40 chapters) and links further ranges at
// /libread/{slug}-{id}/{n}. Walk the ranges and sort by chapter number.
async function tocLibread(startUrl) {
  const u = new URL(startUrl);
  const bookPath = u.pathname.replace(/\/$/, '');
  const chapNum = (href) => parseInt(href.match(/chapter-(\d+)/)?.[1] || '0', 10);
  const collect = (html, base) => regexLinks(html, base, /\/chapter-\d+/).filter((i) => i.url.includes(bookPath));
  const byUrl = new Map();
  const merge = (items) => {
    let added = 0;
    for (const it of items) {
      const prev = byUrl.get(it.url);
      if (!prev) { byUrl.set(it.url, it); added++; }
      else if ((it.title || '').length > (prev.title || '').length) byUrl.set(it.url, it);
    }
    return added;
  };
  merge(collect(await smartGetText(startUrl), startUrl));
  for (let n = 2; n <= 80; n++) {
    let html;
    html = await retryTocPage(() => smartGetText(`${u.origin}${bookPath}/${n}`), byUrl.size);
    if (!html) break;
    if (!merge(collect(html, startUrl))) break;
  }
  return [...byUrl.values()].sort((a, b) => chapNum(a.url) - chapNum(b.url));
}

// --- Naver Webnovel (novel.naver.com): the series list paginates with
// ?novelId={id}&page={n}, 10 episodes per page, newest first.
async function tocNaver(startUrl) {
  const u = new URL(startUrl);
  const novelId = u.searchParams.get('novelId');
  if (!novelId) return [];
  const volOf = (href) => parseInt(new URL(href, u.origin).searchParams.get('volumeNo') || '0', 10);
  const byVol = new Map();
  for (let page = 1; page <= 200; page++) {
    let html;
    html = await retryTocPage(() => getText(`${u.origin}/webnovel/list?novelId=${novelId}&page=${page}`), byVol.size);
    if (!html) break;
    let found = 0;
    for (const item of regexLinks(html, u.origin, /\/webnovel\/detail/)) {
      if (item.url.includes(`novelId=${novelId}`) && item.url.includes('volumeNo=') && !byVol.has(item.url)) {
        byVol.set(item.url, item); found++;
      }
    }
    if (!found) break;
  }
  return [...byVol.values()].sort((a, b) => volOf(a.url) - volOf(b.url));
}

// --- NovelCEO (novelceo.com, incl. noveldrama.org redirects): the book page
// only embeds the first 30 chapters, but its own JS loads the full list from
// /ajax/chapter-archive?novelId={slug} in one call (NovelBin-family endpoint).
async function tocNovelCeo(startUrl) {
  const u = new URL(startUrl);
  const slug = u.pathname.split('/').filter(Boolean).pop();
  if (!slug) return [];
  try {
    const html = await getText(`${u.origin}/ajax/chapter-archive?novelId=${encodeURIComponent(slug)}`);
    const out = regexLinks(html, u.origin, /\/chapter-\d+/);
    if (out.length) return dedupeByUrl(out);
  } catch { /* fall through */ }
  return [];
}

// --- Nine Heavens (nineheavens.org): the chapter list lives on
// /novels/{slug}/?tab=chapters&page={n}, 50 per page, newest chunk first.
async function tocNineHeavens(startUrl) {
  const u = new URL(startUrl);
  const base = `${u.origin}${u.pathname.replace(/\/?$/, '/')}`;
  const chapNum = (href) => parseInt(href.match(/chapter-(\d+)/)?.[1] || '0', 10);
  const byUrl = new Map();
  for (let page = 1; page <= 60; page++) {
    let html;
    html = await retryTocPage(() => smartGetText(`${base}?tab=chapters&page=${page}`), byUrl.size);
    if (!html) break;
    let found = 0;
    for (const item of regexLinks(html, u.origin, /\/chapter-\d+-/)) {
      if (!byUrl.has(item.url)) { byUrl.set(item.url, item); found++; }
    }
    if (!found) break;
  }
  return [...byUrl.values()].sort((a, b) => chapNum(a.url) - chapNum(b.url));
}

// --- LNMTL (lnmtl.com): the book page is a Vue app embedding lnmtl.volumes;
// each volume's chapters paginate as JSON at /chapter?volumeId={id}&page={n}
// (50 per page, rows carry the chapter slug).
async function tocLnmtl(startUrl) {
  // LNMTL rejects the proxy routes (401/deadline) but serves direct fetches.
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const direct = async (u, json = false) => {
    const r = await fetch(u, { headers: { 'User-Agent': UA, ...(json ? { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } : {}) } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  };
  // www.lnmtl.com answers 401 while the bare domain serves fine — normalize.
  const bare = startUrl.replace('://www.', '://');
  const html = await direct(bare);
  const origin = new URL(bare).origin;
  const volIds = [];
  const vm = html.match(/lnmtl\.volumes\s*=\s*(\[[\s\S]*?\]);/);
  if (vm) {
    try {
      for (const v of JSON.parse(vm[1])) if (v && v.id) volIds.push(v.id);
    } catch { /* fall through */ }
  }
  if (!volIds.length) {
    for (const m of html.matchAll(/"id"\s*:\s*(\d+)[^}]*?"number"\s*:/g)) volIds.push(m[1]);
  }
  const out = [];
  for (const vid of volIds) {
    for (let page = 1; page <= 60; page++) {
      let data;
      data = await retryTocPage(async () => JSON.parse(await direct(`${origin}/chapter?volumeId=${vid}&page=${page}`, true)), out.length);
      if (!data) break;
      const rows = data?.data || [];
      if (!rows.length) break;
      for (const r of rows) if (r?.slug) out.push({ url: `${origin}/chapter/${r.slug}`, title: String(r.title || r.name || r.slug) });
      if (page >= (data.last_page || page)) break;
    }
  }
  return dedupeByUrl(out);
}

// --- Novel-Bin mirrors (novel-bin.com/.net): no index endpoint exists by
// design ("Showing the first 30 chapters"); chapter URLs are purely
// sequential /novel-bin/{slug}/chapter-{n} and the book page prints the
// total (and links the latest chapter). Synthesize the full list.
async function tocNovelBinMirror(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const slug = u.pathname.split('/').filter(Boolean).pop();
  if (!slug) return [];
  const titled = new Map();
  let maxSeen = 0;
  for (const item of regexLinks(html, u.origin, /\/chapter-\d+$/)) {
    const n = parseInt(item.url.match(/chapter-(\d+)$/)?.[1] || '0', 10);
    if (n) { titled.set(n, item); if (n > maxSeen) maxSeen = n; }
  }
  const printed = parseInt(html.replace(/<[^>]+>/g, ' ').match(/(\d[\d,]*)\s*total/i)?.[1]?.replace(/,/g, '') || '0', 10);
  const total = Math.max(maxSeen, printed);
  if (!total) return [...titled.values()];
  const out = [];
  for (let n = 1; n <= total; n++) {
    out.push(titled.get(n) || { url: `${u.origin}/novel-bin/${slug}/chapter-${n}`, title: `Chapter ${n}` });
  }
  return out;
}

// --- ttshu8 (m.ttshu8.com): the book page's range <select> enumerates
// /book/{id}_{n}/ pages of 50 chapters. Walk the ranges in order.
async function tocTtshu8(startUrl) {
  const u = new URL(startUrl);
  const bookM = u.pathname.match(/^(\/book\/\d+)\/?(?:_\d+\/?)?$/);
  if (!bookM) return [];
  const bookPath = bookM[1];
  const byUrl = new Map();
  const merge = (html) => {
    let added = 0;
    for (const item of regexLinks(html, u.origin, /\.html$/)) {
      if (item.url.includes(bookPath + '/') && !byUrl.has(item.url)) { byUrl.set(item.url, item); added++; }
    }
    return added;
  };
  merge(await smartGetText(startUrl));
  for (let n = 2; n <= 60; n++) {
    let html;
    html = await retryTocPage(() => smartGetText(`${u.origin}${bookPath}_${n}/`), byUrl.size);
    if (!html) break;
    if (!merge(html)) break;
  }
  return [...byUrl.values()];
}

// --- xpaoshuba (m.xpaoshuba.com): chapter lists paginate as
// /Partlist/{id}_{n}/ (50 per page); page 1 links the last page.
async function tocXpaoshuba(startUrl) {
  const u = new URL(startUrl);
  const m = u.pathname.match(/\/Partlist\/(\d+)(?:_\d+)?\/?$/i) ||
    u.pathname.match(/\/book\/(\d+)(?:\/index\.html)?\/?$/i);
  if (!m) return [];
  const id = m[1];
  // Direct fetches are fast here (~1s); the proxy sweep is not, and a big
  // book has 250+ list pages — fetch them with a small concurrency pool.
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const direct = async (url) => {
    const r = await fetch(url, { headers: { 'User-Agent': UA } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  };
  const pageItems = (html) => regexLinks(html, u.origin, /\.shtml$/).filter((i) => i.url.includes(`/Partlist/${id}/`));
  const first = await direct(`${u.origin}/Partlist/${id}/`);
  let lastPage = 1;
  for (const mm of first.matchAll(new RegExp(`/Partlist/${id}_(\\d+)/`, 'g'))) lastPage = Math.max(lastPage, parseInt(mm[1], 10));
  const pages = new Map([[1, pageItems(first)]]);
  const queue = [];
  for (let n = 2; n <= Math.min(lastPage, 400); n++) queue.push(n);
  let qi = 0;
  const worker = async () => {
    while (qi < queue.length) {
      const n = queue[qi++];
      try { pages.set(n, pageItems(await direct(`${u.origin}/Partlist/${id}_${n}/`))); } catch { /* skip page */ }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const byUrl = new Map();
  for (let n = 1; n <= lastPage; n++) for (const it of pages.get(n) || []) if (!byUrl.has(it.url)) byUrl.set(it.url, it);
  const out = [...byUrl.values()];
  // Desktop serves the whole catalog on one page (newest-first) and the
  // book page's embedded latest block lands ahead of it; mobile pages
  // ascend. When titles carry chapter numbers, sort ascending outright.
  const chapNo = (t) => parseInt((String(t).match(/第\s*(\d+)\s*章/) || [])[1] || '0', 10);
  const numbered = out.filter((x) => chapNo(x.title) > 0).length;
  if (numbered >= Math.max(10, out.length * 0.9)) out.sort((a, b) => chapNo(a.title) - chapNo(b.title));
  return out;
}

// --- Ilwxs mobile (m.ilwxs.com): the book list paginates on the book URL
// itself — /shu/{id}/ then /shu/{id}_{n}/ (~50 per page, ascending).
async function tocIlwxsMobile(startUrl) {
  const u = new URL(startUrl);
  const m = u.pathname.match(/^\/(shu\/\d+)(?:_\d+)?\/?$/);
  if (!m) return [];
  const bookPath = '/' + m[1];
  const byUrl = new Map();
  const merge = (html) => {
    let added = 0;
    for (const item of regexLinks(html, u.origin, /\.html$/)) {
      if (item.url.includes(bookPath + '/') && !byUrl.has(item.url)) { byUrl.set(item.url, item); added++; }
    }
    return added;
  };
  const first = await smartGetText(startUrl);
  merge(first);
  let lastPage = 1;
  for (const mm of first.matchAll(new RegExp(bookPath.replace('/', '\\/') + '_(\\d+)/', 'g'))) lastPage = Math.max(lastPage, parseInt(mm[1], 10));
  for (let n = 2; n <= Math.min(lastPage, 200); n++) {
    let html;
    html = await retryTocPage(() => smartGetText(`${u.origin}${bookPath}_${n}/`), byUrl.size);
    if (!html) break;
    if (!merge(html) && n > lastPage) break;
  }
  return [...byUrl.values()];
}

// --- WuxiaWorld.com: gRPC-web binary chapter list decoder ---
async function tocWuxiaWorld(url) {
  const u = new URL(url);
  const parts = u.pathname.split('/').filter(Boolean);
  const novelIdx = parts.indexOf('novel');
  const slug = novelIdx >= 0 ? parts[novelIdx + 1] : parts[0];
  if (!slug) throw new Error('WuxiaWorld: novel slug not found');

  const novelUrl = `https://www.wuxiaworld.com/novel/${slug}`;
  const html = await getText(novelUrl);

  let novelId = null;
  const match = html.match(/window\.__REACT_QUERY_STATE__\s*=\s*(\{[\s\S]*?\});\s*(?:window|\n|<\/script>)/);
  if (match) {
    try {
      const data = JSON.parse(match[1]);
      novelId = data.queries?.[0]?.state?.data?.item?.id;
    } catch {}
  }
  if (!novelId) {
    const idMatch = html.match(/"item"\s*:\s*\{\s*"id"\s*:\s*(\d+)/) || html.match(/"id"\s*:\s*(\d+)/);
    if (idMatch) novelId = Number(idMatch[1]);
  }

  if (novelId) {
    try {
      const protoPayload = Buffer.from([0x08, novelId]);
      const header = Buffer.alloc(5);
      header.writeUInt8(0, 0);
      header.writeUInt32BE(protoPayload.length, 1);
      const body = Buffer.concat([header, protoPayload]);

      const gRes = await fetch("https://api2.wuxiaworld.com/wuxiaworld.api.v2.Chapters/GetChapterList", {
        method: "POST",
        headers: {
          "User-Agent": UA,
          "Content-Type": "application/grpc-web+proto",
          "Accept": "application/grpc-web+proto",
          "x-grpc-web": "1"
        },
        body
      });

      if (gRes.ok) {
        const buf = Buffer.from(await gRes.arrayBuffer());
        const chapters = [];
        let pos = 5;
        while (pos < buf.length - 10) {
          if (buf[pos] === 0x12) {
            let nameLen = buf[pos + 1];
            let nameOffset = pos + 2;
            if (nameLen & 0x80) {
              nameLen = (nameLen & 0x7f) | (buf[pos + 2] << 7);
              nameOffset = pos + 3;
            }
            if (nameLen > 0 && nameLen < 250 && nameOffset + nameLen < buf.length) {
              const name = buf.subarray(nameOffset, nameOffset + nameLen).toString("utf-8");
              const nextTagPos = nameOffset + nameLen;
              if (buf[nextTagPos] === 0x1a) {
                let slugLen = buf[nextTagPos + 1];
                let slugOffset = nextTagPos + 2;
                if (slugLen & 0x80) {
                  slugLen = (slugLen & 0x7f) | (buf[nextTagPos + 2] << 7);
                  slugOffset = nextTagPos + 3;
                }
                if (slugLen > 0 && slugLen < 250 && slugOffset + slugLen <= buf.length) {
                  const chapSlug = buf.subarray(slugOffset, slugOffset + slugLen).toString("utf-8");
                  if (chapSlug.includes("-") && !chapSlug.includes("http") && !chapSlug.includes("/")) {
                    chapters.push({
                      url: `https://www.wuxiaworld.com/novel/${slug}/${chapSlug}`,
                      title: name.trim() || chapSlug
                    });
                  }
                  pos = slugOffset + slugLen;
                  continue;
                }
              }
            }
          }
          pos++;
        }
        if (chapters.length > 0) return chapters;
      }
    } catch (e) {
      console.warn("[fetcher] WuxiaWorld gRPC fetch failed", e?.message || e);
    }
  }

  // Fallback: scrape links from the novel page
  const items = linksFrom(html, novelUrl, 'a[href*="/novel/"][href*="-chapter-"]');
  return dedupeByUrl(items);
}

async function bodyWuxiaWorld(url) {
  return extractWithSelector(parseHtml(await getText(url)),
    '.chapter-content, #chapter-content, .cha-words, .chapter-text, article .content');
}

// --- Inkitt: story reader API ---
async function tocInkitt(url) {
  const storyId = url.match(/stories\/(?:[^\/]+\/)?(\d+)/)?.[1] ||
    url.match(/stories\/(\d+)/)?.[1] ||
    url.match(/story\/(\d+)/)?.[1];
  if (!storyId) return [];

  try {
    const json = await getJson(`https://www.inkitt.com/api/stories/${storyId}`);
    const chapters = json?.chapters || [];
    if (chapters.length) {
      return chapters.map((c, i) => ({
        url: `https://www.inkitt.com/stories/${storyId}/chapters/${c.chapter_number || i + 1}`,
        title: c.name || c.title || `Chapter ${c.chapter_number || i + 1}`,
      }));
    }
  } catch {}

  // Fallback: scrape the story landing page
  const html = await getText(`https://www.inkitt.com/stories/${storyId}`);
  const items = linksFrom(html, `https://www.inkitt.com/stories/${storyId}`, 'a[href*="/chapters/"]');
  return dedupeByUrl(items);
}

async function bodyInkitt(url) {
  // Inkitt only serves the first few chapters anonymously; the rest come back
  // with an empty `#chapterText` inside a `story-page-text_folded` wrapper.
  // The logged-in cookie unlocks them, but public CORS proxies strip Cookie
  // headers — so retry (direct fetch carries the cookie) before giving up.
  // If scraping fails, we hit the internal API if we can extract a chapter ID.
  const attempts = 4;
  let last = "";
  for (let i = 0; i < attempts; i++) {
    let html = "";
    try {
      html = await getText(url);
    } catch {
      await sleep(800 * (i + 1));
      continue;
    }
    const doc = parseHtml(html);
    let content = extractWithSelector(doc, '#chapterText, .story-page-text, .story-body, article');
    let text = (content || "").replace(/<[^>]+>/g, "").trim();

    // If blank/gated, try the chapter API fallback
    if (text.length < 50) {
      const chapterId = url.match(/chapters\/(\d+)/)?.[1];
      if (chapterId) {
        try {
          const apiJson = await getJson(`https://www.inkitt.com/api/chapters/${chapterId}`);
          const apiContent = apiJson?.chapter?.text || apiJson?.text || "";
          if (apiContent.length > 50) {
             content = apiContent.split('\n').map(p => `<p>${p}</p>`).join('');
             text = apiContent;
          }
        } catch {}
      }
    }

    if (text.length > 50) return content;
    last = content || last;

    if (/story-page-text_folded/.test(html) || text.includes("Writers Write") || text.includes("Galatea app")) {
      // Gated response — the cookie didn't reach the origin or was ignored.
      blockedHosts.delete(new URL(url).hostname);
      await sleep(1500 * (i + 1));
      continue;
    }
    await sleep(800 * (i + 1));
  }
  return last;
}

// --- ReadLightNovel (.me / .org / .mobi): AJAX chapter list ---
async function tocReadLightNovel(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const origin = new URL(url).origin;
  // Try AJAX endpoint
  const novelId = html.match(/data-novel-id=["'](\d+)["']/)?.[1] ||
    html.match(/"novel_id"\s*:\s*(\d+)/)?.[1];
  if (novelId) {
    const ajaxHtml = await tryText(`${origin}/ajax/chapters/?novel_id=${novelId}`);
    const items = linksFrom(ajaxHtml, origin, 'a[href]')
      .filter(i => /chapter|chap|ch-?\d/i.test(i.url));
    if (items.length) return items;
  }
  // Fallback: HTML chapter list
  const items = linksFrom(html, url, '.list-chapter a, ul.chapter-list a, #chapter-list a');
  return dedupeByUrl(items);
}

async function bodyReadLightNovel(url) {
  return extractWithSelector(parseHtml(await getText(url)),
    '.chapter-content, #chapter-content, .desc, .novel-body');
}

// --- KnoxT / KnoxT Space: WP-based EN translation ---

// --- Chrysanthemum Garden: WP-based BL/danmei translations ---

// --- Genesis Translations: WP-based translation group ---

// --- Novel Nest: aggregator with chapter list ---

// --- NovelMtl: simple HTML chapter list ---

// --- Literotica: a series' chapters all sit on ONE series page
// (/series/se/{id-or-slug}) inside a "Table of Contents" section; story
// pages (/s/{slug}) link their series and otherwise paginate themselves
// with ?page=N anchors. Page-wide /s/ sweeps pollute the TOC with the
// series URL's own ?dialog=new-story variant, /comments links and other
// stories' footer slugs, so every result is cleaned of those.
function litCleanToc(items) {
  return dedupeByUrl((items || []).filter((i) =>
    i.url && !i.url.includes('?dialog=') && !/\/comments\/?($|\?)/.test(i.url)));
}

async function tocLiterotica(url) {
  const origin = 'https://www.literotica.com';
  const u = new URL(url);
  const html = await smartGetText(url);
  const doc = parseHtml(html);

  if (u.pathname.includes('/series/')) {
    // Primary: the anchors inside the "Table of Contents" container.
    const heads = [...doc.querySelectorAll('h1, h2, h3')];
    const h = heads.find((el) => textOf(el).toLowerCase() === 'table of contents');
    if (h) {
      let node = h;
      for (let up = 0; up < 4 && node; up++) {
        node = node.parentElement;
        if (!node) break;
        const items = [...node.querySelectorAll('a[href*="/s/"]')].map((a) => ({
          url: absoluteUrl(origin, a.getAttribute('href')),
          title: textOf(a),
        }));
        const cleaned = litCleanToc(items);
        if (cleaned.length) return cleaned;
      }
    }
    // Fallback: on the sampled series pages the page-wide /s/ anchor set is
    // exactly the chapter set once dialog/comment variants are removed.
    return litCleanToc(linksFrom(html, origin, 'a[href*="/s/"]'));
  }

  if (u.pathname.startsWith('/s/')) {
    // A story in a series: recurse into the series page for the full list.
    const seriesLink = linksFrom(html, origin, 'a[href*="/series/se/"]')
      .find((i) => new URL(i.url).pathname.startsWith('/series/se/'));
    if (seriesLink) return tocLiterotica(seriesLink.url);
    // Single story: its own pagination anchors give the page count.
    const base = url.split('?')[0];
    let maxPage = 1;
    for (const a of linksFrom(html, origin, 'a[href*="?page="]')) {
      const au = new URL(a.url);
      if (au.pathname === u.pathname) {
        maxPage = Math.max(maxPage, parseInt(au.searchParams.get('page') || '1', 10));
      }
    }
    const title = textOf(doc.querySelector('h1')) || 'Chapter 1';
    if (maxPage <= 1) return [{ url: base, title }];
    const pages = [{ url: base, title }];
    for (let p = 2; p <= Math.min(maxPage, 400); p++) pages.push({ url: `${base}?page=${p}`, title: `Page ${p}` });
    return pages;
  }

  // Author page (legacy selectors).
  return litCleanToc(linksFrom(html, origin, 'table.st a[href], .a-story-link a[href]'));
}

async function bodyLiterotica(url) {
  const doc = parseHtml(await getText(url));
  return extractWithSelector(doc, '[class*="article__content"], .aa_ht, .b-story-body-x, #story_text, .story-body');
}

// --- NovelStar: CN novel site, AJAX chapter archive ---

// --- 69shuba.com: CN raw fiction, paginated TOC ---
async function toc69shuba(url) {
  // Normalize: /book/<id>/ or /txt/<id>/ or /<id>/
  const u = new URL(url);
  const parts = u.pathname.split('/').filter(Boolean);
  const idPart = parts.find(p => /^\d+$/.test(p)) || parts[parts.length - 1].replace(/\D/g, '');
  const origin = u.origin;
  // Try both URL patterns
  const candidates = [
    url,
    idPart ? `${origin}/book/${idPart}/` : null,
    idPart ? `${origin}/txt/${idPart}/` : null,
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      const html = await getText(candidate);
      const doc = parseHtml(html);
      const out = [];
      doc.querySelectorAll('#catalog a[href], .catalog a[href], dl dd a[href], #list a[href], .book-list a[href]').forEach(a => {
        const href = a.getAttribute('href');
        if (href && !/login|register|search/.test(href))
          out.push({ url: absoluteUrl(origin, href), title: textOf(a) });
      });
      if (out.length) return dedupeByUrl(out);
    } catch {}
  }
  return [];
}

// --- NovelHi (novelhi.com): chapter pages render a "Loading chapter..."
// shell; the real text comes from a tokenized /content endpoint whose JSON
// payload is ROT13-obfuscated. Tokens are per-page and short-lived, so the
// page and the endpoint are fetched back-to-back in one direct session.
function rot13(s) {
  return s.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}
async function bodyNovelHi(url) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA } });
    const html = await r.text();
    const grab = (id) =>
      html.match(new RegExp(`id="${id}"[^>]*value="([^"]+)"`))?.[1] ||
      html.match(new RegExp(`value="([^"]+)"[^>]*id="${id}"`))?.[1];
    const path = grab('chapterContentPath');
    const token = grab('chapterContentToken');
    if (path && token) {
      const ep = new URL(path, url).href + (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token);
      const r2 = await fetch(ep, { headers: { 'User-Agent': UA, Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } });
      const data = await r2.json().catch(() => null);
      const content = data?.data?.content;
      if (content) return `<div>${rot13(content)}</div>`;
    }
  } catch { /* fall through */ }
  return bodyGeneric(url, '#chr-content, #chapter-content, div.chapter-content');
}

// --- MVLEmpyr (mvlempyr.com/.io): the Webflow book page carries only a
// #novel-code; the chapter list lives in a backend WordPress whose tag id
// is 7^code mod 1999999997 (the site's own JS computes it the same way).
async function tocMvlempyr(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const code = html.match(/id="novel-code"[^>]*>\s*(\d+)/)?.[1] ||
    html.match(/novel-code[^0-9]{0,20}(\d{3,})/)?.[1];
  if (!code) return [];
  let tag = 1n;
  const base = 7n, mod = 1999999997n;
  let exp = BigInt(code);
  let b = base % mod;
  while (exp > 0n) { if (exp & 1n) tag = (tag * b) % mod; b = (b * b) % mod; exp >>= 1n; }
  const api = 'https://chap.heliosarchive.online/wp-json/wp/v2/posts';
  const byNum = new Map();
  for (let page = 1; page <= 12; page++) {
    const r = await fetch(`${api}?tags=${tag}&per_page=500&page=${page}`, { headers: { Accept: 'application/json' } });
    if (!r.ok) break;
    const posts = await r.json().catch(() => []);
    if (!Array.isArray(posts) || !posts.length) break;
    for (const p of posts) {
      const n = parseInt(p?.acf?.chapter_number ?? '', 10);
      if (!n) continue;
      byNum.set(n, { url: `${u.origin}/chapter/${code}-${n}`, title: String(p?.acf?.ch_name || `Chapter ${n}`) });
    }
    const totalPages = parseInt(r.headers.get('x-wp-totalpages') || '1', 10);
    if (page >= totalPages) break;
  }
  return [...byNum.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

// --- LunoxScans (lunoxscans.com): a Madara-based novel site whose chapter
// list is custom markup (a.lunox-chapter-item, newest first). The generic
// TOC picks up the series page itself as a bogus first chapter and keeps
// the date inside each title, so use the site's own list: the
// .lunox-chapter-name span is the clean title, and href="#" entries are
// locked (premium) chapters with no URL (linksFrom already skips those).
// Chapter text comes from the generic parser (.reading-content).
async function tocLunox(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const items = linksFrom(html, u.origin, "a.lunox-chapter-item", ".lunox-chapter-name")
    .filter((i) => /\/chapter-\d+\/?$/.test(i.url));
  const num = (x) => parseInt(x.url.match(/\/chapter-(\d+)\/?$/)?.[1] || "0", 10);
  return dedupeByUrl(items).sort((a, b) => num(a) - num(b));
}

// --- Foxteller (foxteller.com): chapter text comes from POST /aux_dem with
// the page's own d (novel id) / e (chapter id) variables + CSRF token; the
// payload is base64 with A-F substituted by %R?& tokens.
async function bodyFoxteller(url) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  try {
    const r1 = await fetch(url, { headers: { 'User-Agent': UA } });
    const html = await r1.text();
    const d = html.match(/let d\s*=\s*'(\d+)'/)?.[1];
    const e = html.match(/let e\s*=\s*'(\d+)'/)?.[1];
    const csrf = html.match(/name="csrf-token" content="([^"]+)"/)?.[1];
    if (d && e) {
      const cookies = (r1.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
      const r2 = await fetch('https://www.foxteller.com/aux_dem', {
        method: 'POST',
        headers: {
          'User-Agent': UA,
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(csrf ? { 'X-CSRF-TOKEN': csrf } : {}),
          ...(cookies ? { Cookie: cookies } : {}),
        },
        body: JSON.stringify({ x1: d, x2: e }),
      });
      const data = await r2.json().catch(() => null);
      if (data?.aux) {
        const b64 = data.aux
          .replaceAll('%Ra&', 'A').replaceAll('%Rc&', 'B').replaceAll('%Rb&', 'C')
          .replaceAll('%Rd&', 'D').replaceAll('%Rf&', 'E').replaceAll('%Re&', 'F');
        const decoded = Buffer.from(b64, 'base64').toString('utf-8');
        if (decoded.length > 200) return `<div>${decoded}</div>`;
      }
    }
  } catch { /* fall through */ }
  return bodyGeneric(url, 'article');
}

// --- Timotxt (timotxt.com): the book page shows only the latest-12 window;
// the full ordered list lives at /{bookId}/dir.
async function tocTimotxt(startUrl) {
  const u = new URL(startUrl);
  const id = u.pathname.split('/').filter(Boolean)[0];
  if (!id) return [];
  const html = await smartGetText(`${u.origin}/${id}/dir`);
  const items = regexLinks(html, u.origin, /\.html$/)
    .filter((i) => new RegExp(`/${id}/\\d+\\.html$`).test(i.url));
  const num = (x) => parseInt(x.url.match(/(\d+)\.html$/)?.[1] || '0', 10);
  return dedupeByUrl(items).sort((a, b) => num(a) - num(b));
}

// --- Wuxia.click (WuxiaWorld.eu-family software): the book page paginates
// its chapter list inline at ?page=N (~100 per page); chapters live at
// /chapter/{slug}-{n}.
async function tocWuxiaClick(startUrl) {
  const u = new URL(startUrl);
  const slug = u.pathname.split('/').filter(Boolean).pop();
  if (!slug) return [];
  const base = `${u.origin}/novel/${slug}`;
  const byNum = new Map();
  const collect = (html) => {
    for (const item of regexLinks(html, u.origin, /\/chapter\//)) {
      const n = parseInt(item.url.match(/-(\d+)\/?$/)?.[1] || '0', 10);
      if (n && item.url.includes(`/chapter/${slug}-`)) byNum.set(n, item);
    }
  };
  const first = await smartGetText(base);
  collect(first);
  let maxPage = 1;
  for (const m of first.matchAll(/[?&]page=(\d+)/g)) maxPage = Math.max(maxPage, parseInt(m[1], 10));
  for (let p = 2; p <= Math.min(maxPage, 80); p++) {
    let html;
    html = await retryTocPage(() => smartGetText(`${base}?page=${p}`), byNum.size);
    if (!html) break;
    collect(html);
  }
  return [...byNum.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

// --- RealmRead (realmread.com): a Next.js App Router site (Supabase
// backend) hosting ~2,300 progression-fantasy / cultivation novels.
// Free, no login; CF-fronted but not blocking server fetches.
//   Novel page: /novel/<slug> — the HTML lists only chapters 1–25 +
//     the last chapter, but chapter URLs are sequential
//     (/novel/<slug>/chapter/<N>) and the total is in the page JSON
//     (chapter_count), so the TOC is constructed as chapters 1..N.
//   Chapter URL: /novel/<slug>/chapter/<N>.
//   Chapter prose: <div class="group relative transition-all
//     duration-300 rounded-lg opacity-100"> inside the single
//     <article> — one div per paragraph; each also holds a
//     "Comment on paragraph" button (SVG only) to strip.
//   Search is client-side only (no working server-side API), so no
//     dedicated search is wired — the generic engine search covers it.
// Verified live on A Will Eternal (1,314 chapters).
const REALMREAD_ORIGIN = "https://www.realmread.com";

function realmreadNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

async function tocRealmRead(tocUrl) {
  const slug = realmreadNovelSlug(tocUrl);
  if (!slug)
    throw new Error("RealmRead: could not read the novel slug from the URL");
  const base = `${REALMREAD_ORIGIN}/novel/${encodeURIComponent(slug)}`;
  const html = await smartGetText(base, 15000, 45000);
  // Total chapter count: the page JSON carries "chapter_count":N for the
  // main novel first (later matches are "similar novels"). Cross-check
  // against the largest chapter number linked on the page (the novel
  // page lists chapters 1–25 plus the last chapter).
  let total = 0;
  const cm = html.match(/chapter_count\\?":(\d+)/);
  if (cm) total = parseInt(cm[1], 10);
  let maxLink = 0;
  for (const m of html.matchAll(/\/novel\/[^/"?#]+\/chapter\/(\d+)/g)) {
    maxLink = Math.max(maxLink, parseInt(m[1], 10));
  }
  total = Math.max(total, maxLink);
  if (!total)
    throw new Error("RealmRead: no chapters found for this novel");
  const out = [];
  for (let n = 1; n <= total; n++) {
    out.push({
      url: `${base}/chapter/${n}`,
      title: `Chapter ${n}`,
      _num: n,
    });
  }
  return out;
}

async function bodyRealmRead(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 15000, 45000));
  const texts = [];
  const article = doc.querySelector("article");
  const paras = article
    ? article.querySelectorAll(
        "div.group.relative.transition-all.duration-300.rounded-lg.opacity-100"
      )
    : [];
  for (const p of paras) {
    // The prose lives in the inner <div class="relative"><div>…</div></div>;
    // the sibling button container holds only SVG icons.
    const inner = p.querySelector("div.relative > div");
    const t = ((inner || p).textContent || "")
      .replace(/[\u200B\u200C\u200D\uFEFF]/g, "")
      .trim();
    if (t) texts.push(t);
  }
  if (!texts.length)
    throw new Error("RealmRead: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

async function realmreadMeta(tocUrl) {
  const slug = realmreadNovelSlug(tocUrl);
  if (!slug) return null;
  const html = await smartGetText(
    `${REALMREAD_ORIGIN}/novel/${encodeURIComponent(slug)}`,
    15000,
    45000
  );
  const doc = parseHtml(html);
  const ogTitle =
    doc.querySelector('meta[property="og:title"]')?.getAttribute("content") ||
    "";
  // og:title is "<Title> by <Author> — Read Free | RealmRead".
  const title = ogTitle.split(" by ")[0].trim();
  if (!title) return null;
  const ogImage =
    doc.querySelector('meta[property="og:image"]')?.getAttribute("content") ||
    "";
  const ogDesc =
    doc.querySelector('meta[property="og:description"]')?.getAttribute("content") ||
    "";
  const authorMatch = ogTitle.match(/ by (.+?) — /);
  return {
    title,
    author: authorMatch ? authorMatch[1].trim() : "",
    cover: ogImage,
    description: String(ogDesc || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  };
}

// --- NovelArchive (novelarchive.st): a custom JS app. The HTML pages
// are server-rendered and work from a datacenter IP, but the JSON API
// (/api/*) is Cloudflare-challenged, and search is API-only — so no
// dedicated search is wired (the generic engine search covers it).
//   Novel page: /novel?id=<24-hex-id> — the HTML lists only ch 1
//     ("Start Reading") and ch N ("Read Latest"), but the total is in
//     <span id="novel-total-chapters">N</span>, and chapter URLs are
//     sequential (/reader?novel=<id>&chapter=<N>), so the TOC is
//     constructed as chapters 1..N.
//   Chapter URL: /reader?novel=<id>&chapter=<N>.
//   Chapter prose: <article id="reader-article" class="reading-content">
//     holds the prose as <p> tags.
// Verified live on "MTL-What are you looking at? You're the female
// lead too!" (123 chapters).
const NOVELARCHIVE_ORIGIN = "https://novelarchive.st";

function novelArchiveNovelId(url) {
  try {
    const u = new URL(url);
    return u.searchParams.get("novel") || u.searchParams.get("id") || null;
  } catch {
    return null;
  }
}

async function tocNovelArchive(tocUrl) {
  const id = novelArchiveNovelId(tocUrl);
  if (!id)
    throw new Error("NovelArchive: could not read the novel id from the URL");
  const html = await smartGetText(
    `${NOVELARCHIVE_ORIGIN}/novel?id=${encodeURIComponent(id)}`,
    15000,
    45000
  );
  let total = 0;
  const m = html.match(
    /id=["']novel-total-chapters["'][^>]*>\s*(\d+)\s*</i
  );
  if (m) total = parseInt(m[1], 10);
  // Cross-check against the largest chapter number linked on the page.
  let maxLink = 0;
  for (const mm of html.matchAll(/chapter=(\d+)/g)) {
    maxLink = Math.max(maxLink, parseInt(mm[1], 10));
  }
  total = Math.max(total, maxLink);
  if (!total)
    throw new Error("NovelArchive: no chapters found for this novel");
  const out = [];
  for (let n = 1; n <= total; n++) {
    out.push({
      url: `${NOVELARCHIVE_ORIGIN}/reader?novel=${encodeURIComponent(id)}&chapter=${n}`,
      title: `Chapter ${n}`,
      _num: n,
    });
  }
  return out;
}

async function bodyNovelArchive(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 15000, 45000));
  const article = doc.querySelector("article#reader-article");
  const texts = [];
  if (article) {
    for (const p of article.querySelectorAll("p")) {
      const t = (p.textContent || "").replace(/[\u200B\u200C\u200D\uFEFF]/g, "").trim();
      if (t) texts.push(t);
    }
  }
  if (!texts.length)
    throw new Error("NovelArchive: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

async function novelarchiveMeta(tocUrl) {
  const id = novelArchiveNovelId(tocUrl);
  if (!id) return null;
  const html = await smartGetText(
    `${NOVELARCHIVE_ORIGIN}/novel?id=${encodeURIComponent(id)}`,
    15000,
    45000
  );
  const doc = parseHtml(html);
  const rawTitle = doc.querySelector("title")?.textContent || "";
  // <title> is "<Title> | Novel Archive".
  const title = rawTitle.split(" | ")[0].trim();
  if (!title) return null;
  return {
    title,
    author: "",
    cover: "",
    description: "",
  };
}

// --- Piaotia (piaotia.com / ptwxz.com): chapter prose has no container at
// all — paragraphs are direct <body> children between div.toplink and
// div.bottomlink. Slice that region and strip the remaining furniture.
async function bodyPiaotia(url) {
  try {
    const html = await smartGetText(url);
    const startM = html.match(/<div class="toplink">/.source ? /<div class="toplink">[\s\S]*?<\/div>/ : null);
    const start = startM ? startM.index + startM[0].length : 0;
    let end = html.indexOf('<div class="bottomlink"', start);
    if (end < 0) end = html.indexOf('<!--', start);
    if (end > start) {
      const slice = html.slice(start, end)
        .replace(/<table[\s\S]*?<\/table>/gi, '')
        .replace(/<center>[\s\S]*?<\/center>/gi, '');
      const text = slice.replace(/<[^>]+>/g, '').trim();
      if (text.length > 300) return `<div>${slice}</div>`;
    }
  } catch { /* fall through */ }
  return bodyGeneric(url, 'body');
}

// --- Quanben (quanben.io): the app's proxy routes barely answer this host
// (direct fetches work instantly). Book pages are shells; the list page
// shows head+tail chapter blocks and the URLs are purely sequential
// /n/{slug}/{n}.html, so synthesize the middle from the tail's max.
async function tocQuanben(startUrl) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const u = new URL(startUrl);
  const slug = u.pathname.match(/\/n\/([a-z0-9-]+)/i)?.[1];
  if (!slug) return [];
  const r = await fetch(`${u.origin}/n/${slug}/list.html`, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const html = await r.text();
  const titled = new Map();
  let max = 0;
  for (const item of regexLinks(html, u.origin, /\.html$/)) {
    const n = parseInt(item.url.match(new RegExp(`/n/${slug}/(\\d+)\\.html$`))?.[1] || '0', 10);
    if (n) { titled.set(n, item); if (n > max) max = n; }
  }
  if (!max) return [...titled.values()];
  const out = [];
  for (let n = 1; n <= max; n++) out.push(titled.get(n) || { url: `${u.origin}/n/${slug}/${n}.html`, title: `Chapter ${n}` });
  return out;
}
async function bodyQuanben(url) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA } });
    if (r.ok) {
      const html = await r.text();
      const out = extractWithSelector(parseHtml(html), 'div#content, div.articlebody');
      if (out && out.replace(/<[^>]+>/g, '').trim().length > 200) return out;
    }
  } catch { /* fall through */ }
  return bodyGeneric(url, 'div#content');
}

// --- WoopRead (woopread.com): a Next.js app (not Madara, despite the old
// routing). The series page's RSC flight payload embeds the complete
// chapter array as escaped JSON: {"number":N,"slug":"chapter-…",…}.
async function tocWoopRead(startUrl) {
  const raw = await smartGetText(startUrl);
  const html = raw.replaceAll('\\"', '"');
  const u = new URL(startUrl);
  const bookPath = u.pathname.replace(/\/$/, '');
  const byNum = new Map();
  for (const m of html.matchAll(/"number":\s*(\d+)\s*,\s*"slug":\s*"(chapter-[^"]+)"/g)) {
    const n = parseInt(m[1], 10);
    if (!byNum.has(n)) byNum.set(n, { url: `${u.origin}${bookPath}/${m[2]}`, title: `Chapter ${n}` });
  }
  // Titles ride along in the same objects when present.
  for (const m of html.matchAll(/"title":\s*"([^"]{1,120})"\s*,\s*"number":\s*(\d+)/g)) {
    const it = byNum.get(parseInt(m[2], 10));
    if (it) it.title = m[1];
  }
  return [...byNum.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

// --- TomoTranslations (tomotranslations.com): the series page links ALL
// chapters, but the early ones live on the old tomotranslations.wordpress.com
// host — the generic sweep's same-host scoping drops them.
async function tocTomoTranslations(startUrl) {
  const html = await smartGetText(startUrl);
  const items = regexLinks(html, startUrl, /\/(19|20)\d{2}\//)
    .filter((i) => /tomotranslations\.(wordpress\.)?com/.test(i.url) && /chapter/i.test(i.url));
  return dedupeByUrl(items);
}

// --- SHMTranslations (shmtranslations.com): the (large) series page links
// every chapter post; harvest the dated /chapter-{N}-… links, deduped by
// path (hrefs mix www and bare hosts).
async function tocShmTranslations(startUrl) {
  const html = await smartGetText(startUrl);
  const byPath = new Map();
  for (const item of regexLinks(html, startUrl, /\/chapter-/)) {
    const p = new URL(item.url).pathname;
    if (/\/chapter-\d+/.test(p) && !byPath.has(p)) byPath.set(p, item);
  }
  const num = (x) => parseInt(new URL(x.url).pathname.match(/chapter-(\d+)/)?.[1] || '0', 10);
  return [...byPath.values()].sort((a, b) => num(a) - num(b));
}

// --- NovelVerseTranslations (novelversetranslations.com): the series page
// paginates its own list at 20/page via ?lcp_page0={N} (List Category Posts).
async function tocNovelVerseTranslations(startUrl) {
  const u = new URL(startUrl);
  const base = `${u.origin}${u.pathname}`;
  const byUrl = new Map();
  const merge = (html) => {
    let added = 0;
    for (const item of regexLinks(html, u.origin, /-chapter-\d+\/?$/)) {
      if (!byUrl.has(item.url)) { byUrl.set(item.url, item); added++; }
    }
    return added;
  };
  const first = await smartGetText(base);
  merge(first);
  let pages = 1;
  for (const m of first.matchAll(/lcp_page0=(\d+)/g)) pages = Math.max(pages, parseInt(m[1], 10));
  for (let p = 2; p <= Math.min(pages, 60); p++) {
    let html;
    html = await retryTocPage(() => smartGetText(`${base}?lcp_page0=${p}`), byUrl.size);
    if (!html) break;
    if (!merge(html)) break;
  }
  const num = (x) => parseInt(x.url.match(/-chapter-(\d+)\/?$/)?.[1] || '0', 10);
  return [...byUrl.values()].sort((a, b) => num(a) - num(b));
}

// --- ZirusMusings (zirusmusings.net): only Vol 0 renders as anchors; the
// full list is an embedded JSON blob (volumes[].chapters[] with string ids
// like "119" for main chapters and "0-01" for omake).
async function tocZirusMusings(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const series = u.pathname.split('/').filter(Boolean).pop();
  const out = [];
  const seen = new Set();
  // The page embeds every series on the site — scope to this series' slug.
  const scoped = new RegExp(`"series":\\s*"${series}","volume":\\s*\\d+,\\s*"chapter":\\s*"([0-9]+(?:-[0-9]+)?)"`, 'g');
  for (const m of html.matchAll(scoped)) {
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ url: `${u.origin}/series/${series}/${id}`, title: id.startsWith('0-') ? `Omake ${id}` : `Chapter ${id}` });
  }
  const key = (x) => {
    const id = x.url.split('/').pop();
    return id.includes('-') ? parseFloat('0.' + id.split('-')[1]) : parseInt(id, 10);
  };
  return out.sort((a, b) => key(a) - key(b));
}

// --- PawRead (pawread.com): the full chapter list IS in the book page, but
// as onclick divs (goC('id')), not anchors — only "Latest Release" is a link.
// Extract the ids + titles from #chapter-list-1 and synthesize reader URLs.
async function tocPawRead(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const slug = u.pathname.split('/').filter(Boolean).pop();
  const out = [];
  const region = html.slice(html.indexOf('chapter-list-1'));
  for (const m of region.matchAll(/onclick="goC\('(\d+)'\);?"[\s\S]{0,400}?<span class="c_title">([^<]+)<\/span>/g)) {
    out.push({ url: `${u.origin}/novel/${slug}/${m[1]}.html`, title: m[2].trim() });
  }
  return out;
}

// --- Teanovel (teanovel.com): book pages embed only the latest chapter;
// the full list is a first-party JSON endpoint keyed by the book slug.
async function tocTeanovel(startUrl) {
  const u = new URL(startUrl);
  const slug = u.pathname.split('/').filter(Boolean).pop();
  // Was a raw direct fetch: from the Heroku dyno it fails (the API route
  // rejects that egress), so the dedicated parser threw and the generic
  // sweep returned 6 navigation links as the "TOC" while the live reader
  // (proxy-routed) correctly showed 589. Route through getJson like the
  // other JSON-backed parsers: direct first, then lovable, then the CF
  // worker, with challenge detection and blocked-host handling.
  const j = await getJson(`${u.origin}/api/novel/chapter-list?slug=${encodeURIComponent(slug)}`);
  const rows = Array.isArray(j?.data) ? j.data : [];
  return rows
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((c) => ({ url: `${u.origin}/novel/${slug}/${c.order}`, title: c.title || `Chapter ${c.order}` }));
}

// --- WeTriedTLS (wetriedtls.com): a Next.js front over an external API at
// api.wetriedtls.com. The series page's payload carries series_id; chapters
// come from /chapters/{id} (free) plus /chapters/{id}/paid.
async function tocWeTriedTls(startUrl) {
  const u = new URL(startUrl);
  let html = await smartGetText(startUrl);
  let seriesId = html.match(/series_id[^0-9]{0,8}(\d+)/)?.[1];
  if (!seriesId) {
    try {
      const r = await fetch(startUrl, { headers: DEFAULT_HEADERS });
      if (r.ok) { html = await r.text(); seriesId = html.match(/series_id[^0-9]{0,8}(\d+)/)?.[1]; }
    } catch { /* fall through */ }
  }
  if (!seriesId) return [];
  const api = 'https://api.wetriedtls.com';
  const get = async (path) => {
    const r = await fetch(`${api}${path}`, { headers: { ...DEFAULT_HEADERS, Accept: 'application/json' } });
    if (!r.ok) return null;
    return r.json();
  };
  const byIndex = new Map();
  const addRows = (rows) => {
    for (const c of rows || []) {
      const idx = c.index != null ? parseFloat(c.index) : parseInt(String(c.chapter_name).replace(/\D+/g, ''), 10);
      if (c.chapter_slug && !byIndex.has(idx)) byIndex.set(idx, { url: `${u.origin}${u.pathname.replace(/\/$/, '')}/${c.chapter_slug}`, title: c.chapter_title || c.chapter_name || 'Chapter' });
    }
  };
  const first = await get(`/chapters/${seriesId}?page=1&perPage=100&query=&order=asc`);
  addRows(first?.data);
  const lastPage = first?.meta?.last_page || 1;
  for (let p = 2; p <= Math.min(lastPage, 400); p++) addRows((await get(`/chapters/${seriesId}?page=${p}&perPage=100&query=&order=asc`))?.data);
  // Paid chapters are paywalled — free sites only, do not merge /paid.
  return [...byIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

// --- CkandaWrites (ckandawrites.online): WP series pages server-render the
// complete episode list inside .eplister (newest-first). Scope collection
// to that block (the generic sweep also catches ~0.5% foreign furniture
// links) and reverse into reading order.
async function tocCkandaWrites(startUrl) {
  const html = await smartGetText(startUrl);
  const start = html.indexOf('eplister');
  if (start < 0) return [];
  const end = html.indexOf('</ul>', start);
  const region = html.slice(start, end > start ? end : start + 400000);
  const items = regexLinks(region, startUrl, /chapter|\-\d+\-\d+\/?$/);
  return dedupeByUrl(items).reverse();
}

// --- SnoutAndCo (snoutandco.ca): the JS directory is backed by a static
// JSON index per book: /{folder}/chapters.json; chapter prose lives in
// plain-text files at /{folder}/chapters/{filename}.
async function tocSnoutAndCo(startUrl) {
  const u = new URL(startUrl);
  const folder = u.searchParams.get('folder');
  if (!folder) return [];
  const r = await fetch(`${u.origin}/${folder}/chapters.json`, { headers: DEFAULT_HEADERS });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  return (j.chapters || []).map((c) => ({ url: `${u.origin}/${folder}/chapters/${c.filename}`, title: c.title || c.filename }));
}
async function bodySnoutAndCo(url) {
  const r = await fetch(url, { headers: DEFAULT_HEADERS });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const text = await r.text();
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const paras = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return `<div>${paras.map((p) => `<p>${esc(p)}</p>`).join('')}</div>`;
}

// --- Metanovel (m.metanovel.org): the book page embeds only a latest-10
// block plus the head of the list; the complete ascending list paginates
// at /book/{id}/chapters/{n} (200 per page, page count linked on page 1).
// The site also prepends a sequential "\u7b2c{seq}\u7ae0 " to each original
// chapter title (which usually carries its own Chinese-numeral heading),
// producing doubled headings — strip the prepended prefix.
async function tocMetanovel(startUrl) {
  const u = new URL(startUrl);
  const id = u.pathname.match(/\/book\/(\d+)/)?.[1];
  if (!id) return [];
  const pageItems = (html) => regexLinks(html, u.origin, /\/chapter\/\d+\/?$/)
    .filter((i) => i.url.includes(`/book/${id}/chapter/`))
    .map((i) => ({ ...i, title: (i.title || '').replace(/^\u7b2c\s*\d+\s*\u7ae0\s*/, '') || i.title }));
  const first = await smartGetText(`${u.origin}/book/${id}/chapters/1`);
  let maxPage = 1;
  for (const mm of first.matchAll(/\/chapters\/(\d+)/g)) maxPage = Math.max(maxPage, parseInt(mm[1], 10));
  const pages = new Map([[1, pageItems(first)]]);
  const queue = [];
  for (let n = 2; n <= Math.min(maxPage, 100); n++) queue.push(n);
  let qi = 0;
  const worker = async () => {
    while (qi < queue.length) {
      const n = queue[qi++];
      try { pages.set(n, pageItems(await smartGetText(`${u.origin}/book/${id}/chapters/${n}`))); } catch { /* skip page */ }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const byUrl = new Map();
  for (let n = 1; n <= Math.min(maxPage, 100); n++) for (const it of pages.get(n) || []) if (!byUrl.has(it.url)) byUrl.set(it.url, it);
  return [...byUrl.values()];
}

// --- Konkon (konkon.ink, the new home of Zetro Translations): a Nuxt front
// over a public API at api-k.konkon.ink. The SSR series page exposes only a
// slice of the chapters and the chapter page renders "not found" while
// loading via the API, so both TOC and content come from the API.
const KONKON_API = 'https://api-k.konkon.ink/api/public';
async function konkonGet(path) {
  const r = await fetch(`${KONKON_API}${path}`, { headers: { ...DEFAULT_HEADERS, Accept: 'application/json' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
async function tocKonkon(startUrl) {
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
  for (let p = 2; p <= Math.min(lastPage, 50); p++) {
    collect(await konkonGet(`/novels/${encodeURIComponent(slug)}?page=${p}`));
  }
  return [...byId.values()];
}
async function bodyKonkon(chapterUrl) {
  const id = new URL(chapterUrl).pathname.match(/\/read\/chapter\/(\d+)/)?.[1];
  if (!id) return bodyGeneric(chapterUrl, 'article');
  const j = await konkonGet(`/chapters/${id}`);
  const content = j?.data?.content;
  if (typeof content === 'string' && content.trim()) return content;
  // Coin-locked chapters return no content field at all (paywall by design).
  throw new Error('Chapter is locked on konkon.ink (no public content)');
}

// --- JonaxxStories (jonaxxstories.com): a book's landing page carries no
// full chapter list; the chapters are dated WP posts filed under
// /category/{book-slug}/ (10 per archive page, newest-first).
async function tocJonaxxStories(startUrl) {
  const u = new URL(startUrl);
  const bookSlug = u.pathname.split('/').filter(Boolean).pop();
  if (!bookSlug) return [];
  const postRe = new RegExp(`/\\d{4}/\\d{2}/\\d{2}/${bookSlug}-`);
  const byUrl = new Map();
  const merge = (html) => {
    let added = 0;
    for (const item of regexLinks(html, u.origin, postRe)) {
      const clean = item.url.split('#')[0];
      if (!byUrl.has(clean)) { byUrl.set(clean, { ...item, url: clean }); added++; }
    }
    return added;
  };
  const first = await smartGetText(`${u.origin}/category/${bookSlug}/`);
  merge(first);
  let pages = 1;
  for (const m of first.matchAll(new RegExp(`/category/${bookSlug}/page/(\\d+)`, 'g'))) pages = Math.max(pages, parseInt(m[1], 10));
  for (let p = 2; p <= Math.min(pages, 60); p++) {
    let html;
    html = await retryTocPage(() => smartGetText(`${u.origin}/category/${bookSlug}/page/${p}/`), byUrl.size);
    if (!html) break;
    if (!merge(html)) break;
  }
  const num = (x) => {
    const k = x.url.match(/-kabanata-(\d+)/);
    if (k) return parseInt(k[1], 10);
    if (/wakas|epilog/i.test(x.url)) return Number.MAX_SAFE_INTEGER; // "Wakas" = finale
    return 0; // prologue/special posts sort first, in path order among themselves
  };
  return [...byUrl.values()].sort((a, b) => num(a) - num(b) || a.url.localeCompare(b.url));
}

// --- TigerTranslations (tigertranslations.org): the config's div.the-content
// selector is dead (the theme changed); the series page's div.entry-content
// holds plain runs of chapter anchors. Slice that region and keep the
// series' own dated/short chapter posts, sorted by chapter number.
async function tocTigerTranslations(startUrl) {
  const html = await smartGetText(startUrl);
  const start = html.indexOf('entry-content');
  const region = start >= 0 ? html.slice(start, start + 600000) : html;
  const items = regexLinks(region, startUrl, /\/(\d{4}\/\d{2}\/\d{2}\/)?[a-z0-9-]+-?\d+\/?$/)
    .filter((i) => /chapter\s*\d/i.test(i.title) || /-\d+\/?$/.test(new URL(i.url).pathname));
  const num = (x) => parseInt((x.title.match(/chapter\s*(\d+)/i) || x.url.match(/-(\d+)\/?$/))?.[1] || '0', 10);
  return dedupeByUrl(items).sort((a, b) => num(a) - num(b));
}

// --- UniversalNovel (universalnovel.com): /series/{slug}/ pages work via
// the eplister config, but a pasted CHAPTER URL has no eplister and the
// sweep harvests the comments widget. Normalize any input to the series
// page and read its eplister.
async function tocUniversalNovel(startUrl) {
  const u = new URL(startUrl);
  let slug = u.pathname.match(/^\/series\/([a-z0-9-]+)\/?$/i)?.[1];
  if (!slug) slug = u.pathname.match(/^\/([a-z0-9-]+?)-chapter-\d+(?:-\d+)?\/?$/i)?.[1];
  if (!slug) return [];
  const html = await smartGetText(`${u.origin}/series/${slug}/`);
  const start = html.indexOf('eplister');
  if (start < 0) return [];
  const end = html.indexOf('</ul>', start);
  const region = html.slice(start, end > start ? end : start + 400000);
  return dedupeByUrl(regexLinks(region, u.origin, /-chapter-/));
}

// --- WtNovels (wtnovels.com): book pages embed only first+latest links;
// the complete list is server-rendered at /novels/{slug}/chapters/.
async function tocWtNovels(startUrl) {
  const u = new URL(startUrl);
  const slug = u.pathname.match(/\/novels\/([a-z0-9-]+)/i)?.[1];
  if (!slug) return [];
  const html = await smartGetText(`${u.origin}/novels/${slug}/chapters/`);
  const items = regexLinks(html, u.origin, new RegExp(`/novels/${slug}/[^/]+-chapter-\\d+-`));
  const num = (x) => parseInt(x.url.match(/-chapter-(\d+)-/)?.[1] || '0', 10);
  return dedupeByUrl(items).sort((a, b) => num(a) - num(b));
}

// --- Twkan (twkan.com): /book/{id}/index.html renders only a preview
// (first 15 + latest ~21); the page's LoadMore() pulls the complete list
// from /ajax_novels/chapterlist/{id}.html as an HTML fragment.
async function tocTwkan(startUrl) {
  const u = new URL(startUrl);
  const id = u.pathname.match(/\/book\/(\d+)/i)?.[1];
  if (!id) return [];
  const html = await smartGetText(`${u.origin}/ajax_novels/chapterlist/${id}.html`);
  return regexLinks(html, u.origin, new RegExp(`/txt/${id}/`));
}

// --- Novel543 (novel543.com): book pages show Ch 1 + latest 12; the full
// list is the book's /{id}/dir page (single fetch, any length). Chapters
// are /{bookId}/8096_{n}.html; chapter TEXT is split across continuation
// pages 8096_{n}_2.html, _3… which the body parser stitches back together.
async function tocNovel543(startUrl) {
  const u = new URL(startUrl);
  const id = u.pathname.split('/').filter(Boolean)[0];
  if (!/^\d+$/.test(id || '')) return [];
  const html = await smartGetText(`${u.origin}/${id}/dir`);
  const items = dedupeByUrl(regexLinks(html, u.origin, /\/\d+_\d+\.html$/));
  const num = (x) => parseInt(x.url.match(/_(\d+)\.html$/)?.[1] || '0', 10);
  return items.sort((a, b) => num(a) - num(b));
}
async function bodyNovel543(url) {
  const parts = [];
  const first = await bodyGeneric(url, 'div.chapter-content');
  if (first) parts.push(first);
  for (let n = 2; n <= 6; n++) {
    const cont = url.replace(/\.html$/, `_${n}.html`);
    try {
      const html = await bodyGeneric(cont, 'div.chapter-content');
      if (html && html.replace(/<[^>]+>/g, '').trim().length > 100) { parts.push(html); continue; }
    } catch { /* no more parts */ }
    break;
  }
  return parts.join('\n');
}

// --- Novelingua (novelingua.com): hand-maintained SitePad series pages.
// Most series are complete on one page (what exists is all the site hosts);
// the newest tail of long series lives on a sibling /{series}-front/ page
// linked as "Next Chapters". Merge both, sorted numerically.
async function tocNovelingua(startUrl) {
  const u = new URL(startUrl);
  const byUrl = new Map();
  const merge = (html) => {
    for (const item of regexLinks(html, u.origin, /-chapter-/)) if (!byUrl.has(item.url)) byUrl.set(item.url, item);
  };
  const first = await smartGetText(startUrl);
  merge(first);
  const front = first.match(/href="(?:https?:\/\/[^"/]+)?(\/[a-z0-9-]+-front\/?)"/i)?.[1];
  if (front) {
    try { merge(await smartGetText(u.origin + front)); } catch { /* tail stays partial */ }
  }
  const num = (x) => {
    const m = x.url.match(/-chapter-(\d+)/);
    return m ? parseInt(m[1], 10) : -1; // extras (side stories, α) first
  };
  return [...byUrl.values()].sort((a, b) => num(a) - num(b));
}

// --- SciFiStories (scifistories.com): storyInfo.php?id=N is metadata only
// (no chapter links at all). It links a reader index at /s/{id}/{slug} (or
// /n/… for novels) listing every chapter at /s|n/{id}/{slug}/{n}.
// NOTE: anonymous chapter text is truncated mid-chapter by the site
// ("To read the complete story you need to be logged in") — preview-only
// by design; the TOC is the fixable part.
async function tocScifiStories(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const idx = html.match(new RegExp(`href="(/(?:s|n)/\\d+/[^"]+)"`))?.[1];
  if (!idx) return [];
  const indexHtml = await smartGetText(u.origin + idx);
  const items = regexLinks(indexHtml, u.origin, new RegExp(`${idx.replace(/[.*+?^${'{}'}()|[\]\\]/g, '\\$&')}/\\d+$`));
  return items.sort((a, b) => parseInt(a.url.split('/').pop(), 10) - parseInt(b.url.split('/').pop(), 10));
}

// --- OnTimeStory (ontimestory.eu): the series page holds the complete
// list in ONE fetch; the app's generic pagination then invents hundreds of
// templated page URLs from furniture numbers and hangs. Collect the dated
// chapter posts directly, sorted by their slug numbers.
async function tocOntimestory(startUrl) {
  const html = await smartGetText(startUrl);
  const series = new URL(startUrl).pathname.split('/').filter(Boolean).pop();
  const items = regexLinks(html, startUrl, new RegExp(`${series}-chapter-[\\d]`))
    .map((i) => ({ ...i, url: i.url.split('#')[0] })); // drop #comment- furniture variants
  const key = (x) => (x.url.match(/-chapter-([\d-]+)\/?$/)?.[1] || '0').split('-').map((n) => parseInt(n, 10));
  return dedupeByUrl(items).sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
      const d = (ka[i] || 0) - (kb[i] || 0);
      if (d) return d;
    }
    return 0;
  });
}

// --- Asianovel (asianovel.net): story pages server-render the complete
// list and www works end-to-end; the bare-domain form returns TOC 0
// because every chapter href is an absolute www URL and the sweep drops
// cross-origin links. Normalize the input to www and collect here.
async function tocAsianovel(startUrl) {
  const u = new URL(startUrl.replace('://asianovel.net', '://www.asianovel.net'));
  const html = await smartGetText(u.toString());
  const start = html.indexOf('chapter-group__list');
  if (start < 0) return [];
  const region = html.slice(start, start + 500000);
  return dedupeByUrl(regexLinks(region, u.origin, /\/chapter\//));
}

// --- XiaXueNovels (xiaxuenovels.xyz): the novel page mixes two chapter URL
// patterns — the original /chapter-N-slug/ (ch 1-23) and the revised
// /bsi-chapter-N-slug/ (ch 16-223) — plus a stray cross-novel link and
// trashed posts. The generic path collects all 244 links, but the list is
// "impure" (stray + trashed), so its AI chapter filter runs and keeps only
// 131-223. Collect both patterns under the novel's own slug, prefer the
// revised pattern on overlap, sort by chapter number. Chapter 54 has no
// valid link on the site (its only link points to another novel), so the
// full list is 1-53 + 55-223 = 222 chapters.
async function tocXiaxueNovels(startUrl) {
  const html = await smartGetText(startUrl);
  const u = new URL(startUrl);
  const slug = u.pathname.split("/").filter(Boolean).pop();
  if (!slug) return [];
  const items = linksFrom(html, u.origin, "div.sp-body a").filter((i) => i.url.includes("/" + slug + "/"));
  const byNum = new Map();
  for (const item of items) {
    const m = item.url.match(/(?:bsi-)?chapter-(\d+)[-/]/);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    const revised = item.url.includes("/bsi-chapter-");
    const prev = byNum.get(n);
    if (!prev || (revised && !prev.revised)) {
      byNum.set(n, { url: item.url, title: item.title, revised });
    }
  }
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => ({ url: v.url, title: v.title }));
}

// --- Sonako wiki (sonako.fandom.com / sonako.wikia.com): series pages are
// MediaWiki project pages; the sweep harvests wiki furniture. The series
// page's WIKITEXT (via the MW API) is the authoritative ordered chapter
// listing — filter it to the series' own prose pages, drop illustration
// pages, bare volume compilations and redlinks, order by volume.
async function tocSonako(startUrl) {
  const u = new URL(startUrl);
  const origin = 'https://sonako.fandom.com';
  const series = decodeURIComponent(u.pathname.split('/wiki/')[1] || '').replace(/_/g, ' ').trim();
  if (!series) return [];
  const api = async (params) => {
    const r = await fetch(`${origin}/api.php?${params}`, { headers: { ...DEFAULT_HEADERS, Accept: 'application/json' } });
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
    if (/^(category|file|image|mediawiki|template|help|special|sonako|user|talk)/i.test(title)) continue;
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

// --- Readingpia (readingpia.me): prose is server-rendered but interleaved
// with decoy blocks carrying inline display:none styles and garbage text.
// Strip every display:none element inside the chapter container, then
// extract as usual.
async function bodyReadingpia(url) {
  const html = await smartGetText(url);
  const doc = parseHtml(html);
  doc.querySelectorAll('[style*="display:none"], [style*="display: none"]').forEach((el) => el.remove());
  const out = extractWithSelector(doc, 'div#chapter-body, div.chapter-body, main, article');
  if (out && out.replace(/<[^>]+>/g, '').trim().length > 200) return out;
  return bodyGeneric(url, 'div#chapter-body, div.chapter-body, main, article');
}

// --- Neobook (neobook.org): book and reader pages embed a full state
// object (`var data = {...}`) — the chapters array lists every chapter,
// and the reader page's copy has the requested chapter's complete HTML in
// its entry (loaded:"1"). Parse the embedded JSON; there is no API.
function neobookData(html) {
  const start = html.indexOf('var data = ');
  if (start < 0) return null;
  const open = html.indexOf('{', start);
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = open; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (!depth) {
      try { return JSON.parse(html.slice(open, i + 1)); } catch { return null; }
    } }
  }
  return null;
}
async function tocNeobook(startUrl) {
  const u = new URL(startUrl);
  const book = u.pathname.match(/\/book\/([^/]+)/)?.[1] || u.searchParams.get('book');
  if (!book) return [];
  const data = neobookData(await smartGetText(startUrl));
  const chapters = data?.chapters || [];
  return chapters
    .slice()
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
    .map((c) => ({ url: `${u.origin}/reader/?book=${book}&chapter=${c.token}`, title: c.title || `Chapter ${c.sort}` }));
}
async function bodyNeobook(url) {
  const u = new URL(url);
  const token = u.searchParams.get('chapter');
  const data = neobookData(await smartGetText(url));
  const entry = (data?.chapters || []).find((c) => c.token === token && String(c.loaded) === '1' && (c.data?.html || c.html));
  if (entry) return entry.data?.html || entry.html;
  return bodyGeneric(url, 'div.book-text, article');
}

// --- TruyenNhabo (truyennhabo.com): a Blogger blog; each series is a
// label. Derive the series label from a chapter post (reader nav carries
// data-label), then enumerate the label feed (newest-first JSON), keeping
// the "Chapter NN" posts in numeric order.
async function tocTruyenNhabo(startUrl) {
  const u = new URL(startUrl);
  let label = u.pathname.match(/\/search\/label\/([^/]+)/)?.[1] ? decodeURIComponent(u.pathname.match(/\/search\/label\/([^/]+)/)[1]) : null;
  if (!label) {
    const html = await smartGetText(startUrl);
    label = html.match(/data-label=['"]([^'"]+)['"]/)?.[1]
      || html.match(/<title>([^<]+?)\s*-\s*Chapter/i)?.[1]?.trim()
      || null;
  }
  if (!label) return [];
  const out = [];
  for (let startIndex = 1; startIndex <= 2000; startIndex += 500) {
    const r = await fetch(`https://www.truyennhabo.com/feeds/posts/default/-/${encodeURIComponent(label)}?alt=json&max-results=500&start-index=${startIndex}`, { headers: { ...DEFAULT_HEADERS, Accept: 'application/json' } });
    if (!r.ok) break;
    const j = await r.json();
    const entries = j?.feed?.entry || [];
    if (!entries.length) break;
    for (const e of entries) {
      const title = e.title?.$t || '';
      const href = (e.link || []).find((l) => l.rel === 'alternate')?.href;
      const num = title.match(/chapter\s*(\d+)/i)?.[1];
      if (href && num) out.push({ url: href, title, n: parseInt(num, 10) });
    }
    if (entries.length < 500) break;
  }
  return out.sort((a, b) => a.n - b.n).map(({ url, title }) => ({ url, title }));
}

// --- ixdzs8.com: chapter pages sit behind a JS browser-verification stub
// ("let token = ...; location = ?challenge=<token>") that also sets session
// cookies. Replay the redirect manually in one session to get the real page.
async function bodyIxdzs8(url) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  try {
    const r1 = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
    let html = await r1.text();
    const token = html.match(/let token\s*=\s*"([^"]+)"/)?.[1];
    if (token && html.length < 3000) {
      const cookies = (r1.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
      const sep = url.includes('?') ? '&' : '?';
      const r2 = await fetch(`${url}${sep}challenge=${encodeURIComponent(token)}`, {
        headers: { 'User-Agent': UA, ...(cookies ? { Cookie: cookies } : {}) },
        redirect: 'follow',
      });
      const h2 = await r2.text();
      if (h2.length > html.length) html = h2;
    }
    if (html.length >= 3000) return extractWithSelector(parseHtml(html), 'article.page-content > section, section');
  } catch { /* fall through */ }
  return bodyGeneric(url, 'section');
}

async function body69shuba(url) {
  return extractWithSelector(parseHtml(await getText(url)),
    '#content, #booktxt, .booktxt, .readcontent');
}

// --- UUKanshu: CN raw fiction ---

// --- Shanghai Fantasy: chapter list comes from a WordPress JSON API keyed by data-cat ---
async function tocAlicesw(url) {
  // alicesw.com rebuilt as Next.js (deployed 3 Dec 2026): the book page no
  // longer renders .mulu_list, /other/chapters/id/<id>.html 404s, and book
  // URLs moved from /novel/<id> to /books/<id> — so the old parser threw
  // "book id not found" on every book and the generic fallback returned a
  // partial, scrambled list (it silently dropped ch 1–2: the AI filter's
  // prev/next subtraction cannot restore /read/<id> links, which carry no
  // book id in the URL). The chapter list is embedded in the book page as
  // JSON: "initialChapters" (first 10) plus a "chapters" window (latest
  // 10), each entry with its /read/<id>, chapter_index and display_title.
  // A long book's middle is recovered by walking the "下一章" links from
  // the end of the first window to the start of the latest window.
  const readUrl = (id) => `https://www.alicesw.com/read/${id}`;
  const chapterObjs = (clean) => {
    const re = /"id":(\d+),"chapter_no":\d+,"book_id":\d+,"title":"((?:[^"\\]|\\.)*)","chapter_index":(\d+),"display_number":(\d+),"display_title":"((?:[^"\\]|\\.)*)"/g;
    return [...clean.matchAll(re)].map((m) => ({
      url: readUrl(m[1]),
      title: m[5].replace(/\\"/g, '"'),
      idx: Number(m[3]),
    }));
  };
  const pageTitle = (clean) => {
    const m = clean.match(/"display_title":"((?:[^"\\]|\\.)*)"/);
    return m ? m[1].replace(/\\"/g, '"') : "";
  };
  const nextLink = (doc) =>
    [...doc.querySelectorAll("a[href]")].find(
      (a) => (a.getAttribute("href") || "").startsWith("/read/") && a.textContent.trim() === "下一章"
    );

  let pageUrl = url;
  let html = await getText(pageUrl);
  let doc = parseHtml(html);
  if (/\/read\/\d+/.test(pageUrl)) {
    const bl = [...doc.querySelectorAll("a[href]")].find((a) => /^\/books\/\d+/.test(a.getAttribute("href") || ""));
    if (bl) {
      pageUrl = new URL(bl.getAttribute("href"), "https://www.alicesw.com/").href;
      html = await getText(pageUrl);
      doc = parseHtml(html);
    }
  }
  const bookTitle = (doc.querySelector("h1")?.textContent || "").trim();
  const clean = html.replace(/\\"/g, '"');
  // 22 Dec 2026: chapter pages dropped their 下一章 anchors, so the
  // gap-walk below silently returned only the 20 embedded chapters
  // (forum report 21 Dec: "only went to 20"). The site's own chapters
  // API returns the full list in one call — use it first.
  const bookId = clean.match(/"book_id":(\d+)/)?.[1];
  if (bookId) {
    try {
      const api = await getJson(`https://www.alicesw.com/api/v1/books/${bookId}/chapters`);
      const rows = Array.isArray(api?.data) ? api.data : [];
      const list = rows
        .filter((c) => c && c.chapter_no && c.is_free !== false)
        .map((c) => ({ url: readUrl(c.chapter_no), title: c.display_title || c.title || `Chapter ${c.display_number || ""}`.trim() }));
      if (list.length) return list;
    } catch { /* fall through to embedded windows + walk */ }
  }
  let out = chapterObjs(clean);
  // The JSON windows miss unnumbered extras (e.g. a 后记 epilogue, which
  // is rendered as a chapter row but is not a chapter object), so merge in
  // any /read/ row the JSON did not cover, in page order.
  const cleanAnchorTitle = (a) => {
    const span = a.querySelector('[class*="ChapterList_title"]');
    const t = (span ? span.textContent : a.textContent).trim();
    return t.replace(/\s*\d[\d,]*\s*字\s*·.*$/, "").trim();
  };
  const seen = new Map(out.map((c) => [c.url, c]));
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    if (!href.startsWith("/read/")) continue;
    const title = cleanAnchorTitle(a);
    if (!title || title === "开始阅读") continue;
    const abs = new URL(href, "https://www.alicesw.com/").href;
    if (!seen.has(abs)) seen.set(abs, { url: abs, title, idx: NaN });
  }
  out = [...seen.values()];
  out.sort((a, b) => (a.idx - b.idx) || 0);
  // Fill index gaps by walking 下一章. Only long books have gaps (a short
  // book's JSON windows are contiguous), so small books cost one fetch.
  for (let g = 0; g < out.length - 1; g++) {
    const a = out[g], b = out[g + 1];
    if (!Number.isFinite(a.idx) || !Number.isFinite(b.idx) || b.idx - a.idx <= 1) continue;
    const target = b.url;
    const middle = [];
    const seenWalk = new Set(out.map((c) => c.url));
    let cur = a.url;
    let curHtml;
    try {
      curHtml = await getText(cur);
    } catch {
      break;
    }
    for (let step = 0; step < 2000; step++) {
      const nx = nextLink(parseHtml(curHtml));
      if (!nx) break;
      const nu = new URL(nx.getAttribute("href"), "https://www.alicesw.com/").href;
      if (nu === target || seenWalk.has(nu)) break;
      let nhtml;
      try {
        nhtml = await getText(nu);
      } catch {
        break;
      }
      const nclean = nhtml.replace(/\\"/g, '"');
      if (bookTitle && !nclean.includes(bookTitle)) break;
      middle.push({ url: nu, title: pageTitle(nclean) || "下一章", idx: NaN });
      seenWalk.add(nu);
      cur = nu;
      curHtml = nhtml;
    }
    if (middle.length) out.splice(g + 1, 0, ...middle);
  }
  if (!out.length) throw new Error("AliceSW: no chapters found on book page");
  return out.map(({ url, title }) => ({ url, title }));
}

async function bodyAlicesw(url) {
  // Chapter text loads via /api/v1/chapters/<id> behind a browser
  // reader ticket (22 Dec 2026); the HTML page is a loading shell.
  // Fetch the API inside the Firecrawl browser session, whose cookies
  // carry the ticket.
  const id = url.match(/\/read\/(\d+)/)?.[1];
  if (!id) return bodyGeneric(url, ".read-content, .j_readContent");
  const apiUrl = `https://www.alicesw.com/api/v1/chapters/${id}`;
  let raw = "";
  try {
    raw = await firecrawlFetchHtml(apiUrl);
  } catch (e) {
    if (e?.code === "FIRECRAWL_CAP") throw e;
    raw = "";
  }
  if (raw) {
    try {
      const j = JSON.parse(raw);
      const d = j?.data || j;
      const content = d?.content || d?.body || d?.text || "";
      if (content && content.replace(/<[^>]+>/g, "").trim().length > 20) {
        return /<p[\s>]/i.test(content)
          ? content
          : content.split(/\n{2,}|\r\n\r\n/).map((t) => `<p>${t.trim()}</p>`).join("");
      }
    } catch { /* not JSON: fall through */ }
    if (raw.replace(/<[^>]+>/g, "").trim().length > 500 && !/READER_TICKET/.test(raw)) return raw;
  }
  const e = new Error("AliceSW chapter text requires a browser reader ticket");
  e.blocked = true;
  throw e;
}

async function tocMatchaNovels(url) {
  const base = url.match(/^(https?:\/\/[^/]+\/novela\/[^/?#]+)/i)?.[1];
  if (!base) throw new Error("MatchaNovels: open the novel page, not a chapter");
  const html = (await getText(base)).replace(/\\"/g, '"');
  const i = html.indexOf('"capitulos":[');
  const out = [];
  if (i >= 0) {
    const re = /\["(\d+)","[^"]*",(true|false),(null|"[^"]*")/g;
    re.lastIndex = i;
    const seg = html.slice(i, i + 400000);
    for (const m of seg.matchAll(/\["(\d+)","[^"]*",(true|false),(null|"(?:[^"\\]|\\.)*")/g)) {
      if (m[2] === "true") continue; // VIP / locked
      const name = m[3] === "null" ? "" : m[3].slice(1, -1);
      out.push({ url: `${base}/capitulo/${m[1]}`, title: name ? `Capítulo ${m[1]} - ${name}` : `Capítulo ${m[1]}` });
    }
  }
  if (!out.length) {
    for (const m of html.matchAll(/href="(\/novela\/[^"]+\/capitulo\/(\d+))"/g))
      out.push({ url: new URL(m[1], base).href, title: `Capítulo ${m[2]}` });
  }
  return dedupeByUrl(out).sort((a, b) => Number(a.url.split("/").pop()) - Number(b.url.split("/").pop()));
}

async function tocShanghaiFantasy(url) {
  let html = await getText(url);
  let cat = html.match(/data-cat=["']?(\d+)/i)?.[1];
  if (!cat) {
    const novel = html.match(/href=["'](https?:\/\/shanghaifantasy\.com\/novel\/[^"']+)["']/i)?.[1];
    if (novel) {
      html = await getText(novel);
      cat = html.match(/data-cat=["']?(\d+)/i)?.[1];
    }
  }
  if (!cat) throw new Error("Shanghai Fantasy: chapter list id not found");
  const out = [];
  for (let page = 1; page <= 100; page++) {
    const json = await getJson(
      `https://shanghaifantasy.com/wp-json/fiction/v1/chapters?category=${cat}&order=asc&page=${page}&per_page=100`
    );
    if (!Array.isArray(json) || !json.length) break;
    json
      .filter((c) => c && c.permalink && !c.locked)
      .forEach((c) => out.push({ url: c.permalink, title: String(c.title || "").trim() }));
    if (json.length < 100) break;
  }
  return dedupeByUrl(out);
}

async function bodyShanghaiFantasy(url) {
  const doc = parseHtml(await getText(url));
  doc.querySelectorAll(".patreon1, nav, button, template, #comments, footer, .hideme, .ai-viewports, .code-block, script, ins").forEach((e) => e.remove());
  return extractWithSelector(doc, "div.contenta, body > div.flex, article");
}

// --- NovelNice (novelnice.com) ---
// The site moved from WordPress/Madara to a Next.js design (verified live
// 2026-12-20): novel /read/{slug}, chapters /read/{slug}/chapter-{n}, prose
// in .chapter-prose, and the full chapter list paginated at
// /read/{slug}/chapters?page=N (100 per page, real titles). The novel page
// itself only shows chapter 1 plus the latest 50, so the TOC must walk the
// /chapters pages. Chapter hrefs may arrive proxy-wrapped, so chapter
// numbers are read from the href and canonical URLs are rebuilt.
function novelNiceCleanTitle(raw, n) {
  let t = String(raw || "").replace(/\s+/g, " ").trim();
  t = t.replace(new RegExp(`^${n}\\s+Chapter\\s+${n}\\s+`, "i"), "");
  t = t.replace(new RegExp(`^Chapter\\s+${n}\\s*[:\\-]?\\s*`, "i"), "");
  return t ? `Chapter ${n}: ${t}` : `Chapter ${n}`;
}

async function tocNovelNice(url) {
  const m = String(url).match(/novelnice\.com\/read\/([a-z0-9][a-z0-9-]*)/i);
  if (!m) throw new Error("NovelNice: no novel slug in URL");
  const slug = m[1];
  const origin = new URL(url).origin;
  const byNum = new Map();
  for (let page = 1; page <= 80; page++) {
    const html = await retryTocPage(() => getText(`${origin}/read/${slug}/chapters?page=${page}`), byNum.size);
    if (!html) break;
    const doc = parseHtml(html);
    let added = 0;
    doc.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href") || "";
      const cm = decodeURIComponent(href).match(new RegExp(`/read/${slug}/chapter-(\\d+)`, "i"));
      if (!cm) return;
      const n = parseInt(cm[1], 10);
      if (byNum.has(n)) return;
      const ps = a.querySelectorAll("p");
      const sub = ps.length > 1 ? textOf(ps[1]) : "";
      byNum.set(n, { url: `${origin}/read/${slug}/chapter-${n}`, title: novelNiceCleanTitle(sub, n) });
      added++;
    });
    // A middle page can list fewer than 100 (verified: page 4 of a
    // 947-chapter novel lists 98), so only an empty page ends the walk.
    if (!added) break;
  }
  if (!byNum.size) throw new Error("NovelNice: no chapters found");
  return [...byNum.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

async function bodyNovelNice(url) {
  const doc = parseHtml(await getText(url));
  const prose = doc.querySelector(".chapter-prose");
  if (!prose) return extractWithSelector(doc, ".chapter-prose, article, .entry-content");
  // The first paragraph repeats the chapter heading twice before the prose
  // starts ("1: Chapter 1: X 1: Chapter 1: X When ..."). Strip the repeated
  // heading prefix when the same segment appears back to back.
  const first = prose.querySelector("p");
  if (first) {
    const t = first.textContent || "";
    const dup = t.match(/^(.{4,90}?)\1\s*/);
    if (dup && /chapter|prologue|episode|part/i.test(dup[1])) first.textContent = t.slice(dup[0].length);
  }
  return prose.innerHTML;
}

// --- NovelFreely (novelfreely.com) ---
// Next.js site (verified live 2026-12-20): novel /novel/{slug}, chapters
// /novel/{slug}/chapter/chapter-{n}-{uuid} (UUIDs cannot be constructed, so
// TOC pages must be harvested). Each ?page=N TOC page (20 chapters) embeds
// the chapter list as RSC flight JSON with id/serial/title per chapter.
// Chapter prose sits in article#chapter-content as clean paragraphs, with
// a trailing "Next Chapter" paragraph to strip.
function novelFreelyPageChapters(html, slug, origin) {
  const out = [];
  const flat = String(html || "").replace(/\\"/g, '"').replace(/\\u0026/g, "&");
  const re = /"id":"(chapter-(\d+)-[^"]+)","serial":(\d+),[\s\S]{0,400}?"title":"([^"]*)"/g;
  let m;
  while ((m = re.exec(flat))) {
    const serial = parseInt(m[3], 10);
    const title = m[4].replace(/\s+/g, " ").trim();
    out.push({
      serial,
      url: `${origin}/novel/${slug}/chapter/${m[1]}`,
      title: title || `Chapter ${serial}`,
    });
  }
  return out;
}

async function tocNovelFreely(url) {
  const m = String(url).match(/novelfreely\.com\/novel\/([a-z0-9][a-z0-9-]*)/i);
  if (!m) throw new Error("NovelFreely: no novel slug in URL");
  const slug = m[1];
  const origin = new URL(url).origin;
  const first = await getText(`${origin}/novel/${slug}`);
  const bySerial = new Map();
  const take = (html) => {
    for (const c of novelFreelyPageChapters(html, slug, origin)) {
      if (!bySerial.has(c.serial)) bySerial.set(c.serial, c);
    }
  };
  take(first);
  // Page count: the raw HTML carries no ?page= links (pagination is
  // client-side), but the flight JSON states the chapter total
  // ("total":4710, mirrored as JSON-LD numberOfPages). Derive pages
  // from that; without a total, walk until a batch adds nothing.
  const flatFirst = first.replace(/\\"/g, '"');
  const totalM = flatFirst.match(/"total"\s*:\s*(\d+)/) || flatFirst.match(/"numberOfPages"\s*:\s*(\d+)/);
  const perPage = Math.max(1, bySerial.size);
  let totalPages = totalM ? Math.ceil(parseInt(totalM[1], 10) / perPage) : 0;
  for (const pm of first.matchAll(/[?&]page=(\d+)/g)) totalPages = Math.max(totalPages, parseInt(pm[1], 10));
  // 20 chapters per page means a 4,700-chapter novel spans ~236 pages;
  // fetch in parallel batches (the streaming TOC route carries long
  // walks; batches keep the plain route as fast as the proxies allow).
  const BATCH = 16;
  const MAX_PAGES = 2000;
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  // NovelFreely throttles after a burst (observed live 2026-12-20: one
  // walk returned all 4,710 chapters, the next truncated at 4,270).
  // Track which pages came back short and re-fetch just those pages in
  // later rounds instead of silently shipping a truncated TOC.
  const pageCount = new Map();
  const takePage = (p, html) => {
    const before = bySerial.size;
    if (html) take(html);
    pageCount.set(p, bySerial.size - before + (pageCount.get(p) || 0));
    return bySerial.size - before;
  };
  pageCount.set(1, bySerial.size);
  const fetchPages = async (pages) => {
    let added = 0;
    for (let i = 0; i < pages.length; i += BATCH) {
      const slice = pages.slice(i, i + BATCH);
      const htmls = await Promise.all(slice.map((p) => tryText(`${origin}/novel/${slug}?page=${p}`)));
      slice.forEach((p, j) => { added += takePage(p, htmls[j]); });
      await sleepMs(250);
    }
    return added;
  };
  if (totalPages) {
    const all = [];
    for (let p = 2; p <= Math.min(totalPages, MAX_PAGES); p++) all.push(p);
    await fetchPages(all);
    for (let round = 0; round < 3; round++) {
      const short = all.filter((p) => (pageCount.get(p) || 0) < perPage && p < totalPages);
      if (!short.length) break;
      await sleepMs(3000);
      await fetchPages(short);
    }
  } else {
    for (let start = 2; start <= MAX_PAGES; start += BATCH) {
      const pages = [];
      for (let p = start; p < start + BATCH; p++) pages.push(p);
      if (!(await fetchPages(pages))) break;
    }
  }
  if (!bySerial.size) throw new Error("NovelFreely: no chapters found");
  return [...bySerial.values()].sort((a, b) => a.serial - b.serial).map(({ url: u, title }) => ({ url: u, title }));
}

async function bodyNovelFreely(url) {
  const doc = parseHtml(await getText(url));
  const article = doc.querySelector("article#chapter-content, article");
  if (!article) return extractWithSelector(doc, "article#chapter-content, article");
  article.querySelectorAll("a, button, script, ins").forEach((e) => e.remove());
  const ps = article.querySelectorAll("p");
  const last = ps[ps.length - 1];
  if (last && /^(next chapter|previous chapter)$/i.test((last.textContent || "").trim())) last.remove();
  return article.innerHTML;
}

// --- ReadNovelMtl (readnovelmtl.com) ---
async function tocReadNovelMtl(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const origin = new URL(url).origin;
  const menu = doc.querySelector("#chapters") ? doc.querySelector("#chapters").parentElement : doc.querySelector(".accordion");
  let items = [];
  if (menu) {
    menu.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href");
      if (href) {
        items.push({ url: absoluteUrl(origin, href), title: (a.textContent || "").trim() });
      }
    });
  }
  if (!items.length) {
    items = linksFrom(html, origin, ".chapter-list a, .list-chapter a, #idData a, .chapters a, .ch-list a");
  }
  return dedupeByUrl(items);
}

async function bodyReadNovelMtl(url) {
  const doc = parseHtml(await getText(url));
  return extractWithSelector(doc, "#content, .chapter-content, #chr-content");
}

// --- NovelPhoenix (novelphoenix.com) ---
// Chapter list is paginated at /novel/<slug>/chapters?page=N, 100 per page
// (verified live 2026-12-05: Shadow Slave page 1 = ch 1–100). Direct fetch
// 403s from datacenter IPs, so smartGetText (proxy routes) is used here.
// Chapter pages carry the prose in div#content (10,471 chars for ch 1).
async function tocNovelphoenix(url) {
  const m = String(url).match(/novelphoenix\.com\/novel\/([a-z0-9][a-z0-9\-]*)/i);
  if (!m) throw new Error("NovelPhoenix: no novel slug in URL");
  const slug = m[1];
  const base = `https://novelphoenix.com/novel/${slug}`;
  const byNum = new Map();
  for (let page = 1; page <= 200; page++) {
    const html = await smartGetText(`${base}/chapters?page=${page}`, 15000, 45000);
    const doc = parseHtml(html);
    const links = [...doc.querySelectorAll("ul.chapter-list li a[href]")];
    if (!links.length) break;
    for (const a of links) {
      let raw = unwrapProxyUrl(a.getAttribute("href") || "");
      if (raw.startsWith("/")) raw = "https://novelphoenix.com" + raw;
      const cm = raw.match(/\/chapter-(\d+)/);
      if (!cm) continue;
      const num = Number(cm[1]);
      if (!byNum.has(num)) {
        const strong = a.querySelector("strong.chapter-title");
        const title =
          (strong ? strong.textContent.trim() : "") ||
          (a.textContent || "").replace(/\s+/g, " ").trim() ||
          `Chapter ${num}`;
        byNum.set(num, { url: raw, title });
      }
    }
    if (links.length < 100) break;
  }
  if (!byNum.size) throw new Error("NovelPhoenix: no chapters found");
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, e]) => e);
}

// --- TruyenFull (truyenfull.live) ---
// Chapter list is paginated at /<slug>/trang-N/, 50 per page (verified
// live 2026-12-06: Đấu Phá Thương Khung page 1 = ch 1–50, page 2 =
// ch 51–100, pagination runs to /trang-33/). Total pages come from the
// hidden input#total-page, falling back to the largest /trang-N/ link,
// falling back to walking until a page has no chapter links. Chapter
// pages carry the prose in div#chapter-c (8,761 chars for ch 1).
async function tocTruyenfull(url) {
  const m = String(url).match(/truyenfull\.live\/([a-z0-9][a-z0-9\-]*)/i);
  if (!m) throw new Error("TruyenFull: no novel slug in URL");
  const slug = m[1];
  const base = `https://truyenfull.live/${slug}`;
  const byNum = new Map();
  const collect = (doc) => {
    const links = [...doc.querySelectorAll("ul.list-chapter a[href]")];
    const all = links.length ? links : [...doc.querySelectorAll("a[href*=/chuong-]")];
    for (const a of all) {
      let raw = unwrapProxyUrl(a.getAttribute("href") || "");
      if (raw.startsWith("/")) raw = "https://truyenfull.live" + raw;
      const cm = raw.match(/\/chuong-(\d+)\//);
      if (!cm) continue;
      const num = Number(cm[1]);
      if (!byNum.has(num)) {
        const title =
          (a.textContent || "").replace(/\s+/g, " ").trim() || `Chương ${num}`;
        byNum.set(num, { url: raw, title });
      }
    }
    return all.length;
  };
  const firstHtml = await smartGetText(`${base}/`, 15000, 45000);
  const firstDoc = parseHtml(firstHtml);
  collect(firstDoc);
  let total = 1;
  const totalInput = firstDoc.querySelector("input#total-page");
  const totalVal = totalInput ? Number(totalInput.getAttribute("value")) : NaN;
  if (Number.isFinite(totalVal) && totalVal > 0) {
    total = totalVal;
  } else {
    for (const a of firstDoc.querySelectorAll("a[href*=/trang-]")) {
      const pm = (a.getAttribute("href") || "").match(/\/trang-(\d+)\//);
      if (pm) total = Math.max(total, Number(pm[1]));
    }
  }
  total = Math.min(total, 200);
  for (let page = 2; page <= total; page++) {
    const html = await smartGetText(`${base}/trang-${page}/`, 15000, 45000);
    const doc = parseHtml(html);
    if (!collect(doc)) break;
  }
  if (!byNum.size) throw new Error("TruyenFull: no chapters found");
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, e]) => e);
}

// --- SkyNovels (skynovels.net, Spanish, API-only) ---
// The site is an Angular SPA whose HTML pages time out from datacenter
// IPs, so everything goes through https://api.skynovels.net/api.
// Novel page: https://www.skynovels.net/novelas/<id>/<nvl_name>.
// TOC: GET /api/novel-chapters/<id> returns {novel: [{chapters: [...]}]};
// chapter objects carry chp_number, chp_name, chp_status, id, isVip.
// Chapters are fetched by id via /api/chapters/<id> (see bodySkynovels),
// so TOC entry URLs are API chapter URLs. Verified live 2026-12-06:
// novel 935 = 13 chapters, ch 1 = 23,400 chars of Spanish prose.
async function tocSkynovels(url) {
  let novelId = null;
  const idMatch = String(url).match(/\/(\d+)(?:\/|$)/);
  if (idMatch) {
    novelId = idMatch[1];
  } else {
    const slugMatch = String(url).match(/\/([a-z0-9][a-z0-9\-]*)\/?(?:[?#]|$)/i);
    if (!slugMatch) throw new Error("SkyNovels: no novel id in URL");
    const slug = slugMatch[1];
    const data = await getJson(
      `https://api.skynovels.net/api/novels?q=${encodeURIComponent(slug.replace(/-/g, " "))}&limit=10&page=1`,
      12000
    );
    const hit = (data?.novels || []).find((n) => n.nvl_name === slug);
    if (!hit) throw new Error("SkyNovels: novel not found for slug " + slug);
    novelId = String(hit.id);
  }
  const data = await getJson(
    `https://api.skynovels.net/api/novel-chapters/${novelId}`,
    15000
  );
  const entry = data?.novel?.[0] || {};
  const chapters = entry.chapters || [];
  const out = [];
  for (const c of [...chapters].sort((a, b) => (a.chp_number || 0) - (b.chp_number || 0))) {
    if (c.chp_status && c.chp_status !== "Active") continue;
    if (c.isVip && c.isVip !== "0" && c.isVip !== 0) continue;
    const num = Number(c.chp_number);
    const id = c.id;
    if (!num || !id) continue;
    out.push({
      url: `https://api.skynovels.net/api/chapters/${id}`,
      title: `Capítulo ${num}`,
    });
  }
  if (!out.length) throw new Error("SkyNovels: no chapters found");
  return out;
}

// --- ChiReads (chireads.com, French) ---
// Novel page: /category/translatedtales/<slug>/ (or /category/original/).
// Volumes are div.chapitre blocks, each with a div.title and <a> chapter
// links; chapter URLs are /translatedtales/<slug>/chapitre-N-.../<date>/.
// Verified live 2026-12-06: "Nécromancien !" = 639 chapter links
// (ch 1–634), ch 1 div#content = 6,769 chars of French prose.
async function tocChireads(url) {
  let pageUrl = String(url);
  const chapMatch = pageUrl.match(/chireads\.com\/(translatedtales|original)\/([a-z0-9][a-z0-9\-]*)\/chapitre-/i);
  if (chapMatch) {
    pageUrl = `https://chireads.com/category/${chapMatch[1]}/${chapMatch[2]}/`;
  }
  const html = await smartGetText(pageUrl, 15000, 45000);
  const doc = parseHtml(html);
  // Volume blocks hold most chapters, but a few links (e.g. the latest
  // chapters at the top of the page) sit outside div.chapitre — collect
  // both sets and dedupe by chapter number.
  const anchors = [
    ...doc.querySelectorAll("div.chapitre a[href]"),
    ...doc.querySelectorAll("a[href*=\"chapitre-\"]"),
  ];
  const byNum = new Map();
  for (const a of anchors) {
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (raw.startsWith("/")) raw = "https://chireads.com" + raw;
    const cm = raw.match(/\/chapitre-(\d+)(?:[-/]|$)/);
    if (!cm) continue;
    const num = Number(cm[1]);
    if (!byNum.has(num)) {
      const text = (a.textContent || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
      // The "Commencer la Lecture" start-reading link points at ch 1
      // but carries no chapter title — fall back to Chapitre N.
      const title = /chapitre/i.test(text) ? text : `Chapitre ${num}`;
      byNum.set(num, { url: raw, title });
    }
  }
  if (!byNum.size) throw new Error("ChiReads: no chapters found");
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, e]) => e);
}

// --- NovelFrance (novelfrance.fr, French, API-only) ---
// TOC: GET /api/chapters/<slug>?skip=<n>&take=100 returns
// {total, hasMore, chapters: [{chapterNumber, title, slug, isPremium,
// wordCount}]}. Chapter pages are /novel/<slug>/<chapterSlug> with prose
// in .chapter-content. Verified live 2026-12-06: Shadow Slave = 3,261
// chapters, 0 premium, ch 1 = 11,693 chars. Premium chapters are
// skipped so EPUBs contain only free chapters.
async function tocNovelFrance(url) {
  const m = String(url).match(/novelfrance\.fr\/novel\/([a-z0-9][a-z0-9\-]*)/i);
  if (!m) throw new Error("NovelFrance: no novel slug in URL");
  const slug = m[1];
  const byNum = new Map();
  let skip = 0;
  let total = 0;
  for (let page = 0; page < 200; page++) {
    const data = await getJson(
      `https://novelfrance.fr/api/chapters/${slug}?skip=${skip}&take=100`,
      15000
    );
    if (data?.total) total = Number(data.total) || total;
    const chapters = data?.chapters || [];
    for (const c of chapters) {
      if (c.isPremium) continue;
      const num = Number(c.chapterNumber);
      const cslug = (c.slug || "").trim();
      if (!num || !cslug || byNum.has(num)) continue;
      const title = (c.title || "").trim()
        ? `Chapter ${num}: ${(c.title || "").trim()}`
        : `Chapter ${num}`;
      byNum.set(num, { url: `https://novelfrance.fr/novel/${slug}/${cslug}`, title });
    }
    if (!data?.hasMore || !chapters.length) break;
    skip += chapters.length;
  }
  // The API's tail paging can miss the last chapter (verified 2026-12-06:
  // skip=3250 returns ch 3250–3260 with hasMore=false while total=3261),
  // so sweep the tail directly and merge anything the walk missed.
  if (total > byNum.size) {
    try {
      const tail = await getJson(
        `https://novelfrance.fr/api/chapters/${slug}?skip=${Math.max(0, total - 10)}&take=20`,
        15000
      );
      for (const c of tail?.chapters || []) {
        if (c.isPremium) continue;
        const num = Number(c.chapterNumber);
        const cslug = (c.slug || "").trim();
        if (!num || !cslug || byNum.has(num)) continue;
        const title = (c.title || "").trim()
          ? `Chapter ${num}: ${(c.title || "").trim()}`
          : `Chapter ${num}`;
        byNum.set(num, { url: `https://novelfrance.fr/novel/${slug}/${cslug}`, title });
      }
    } catch {
      // Tail sweep is best-effort; the walked list stands.
    }
  }
  if (!byNum.size) throw new Error("NovelFrance: no chapters found");
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, e]) => e);
}

// --- XperimentalHamid (xperimentalhamid.com, WordPress blog, ~2 novels) ---
// The tag-archive TOC would need a ~784-page walk, so the TOC uses the
// WordPress REST API instead: resolve the novel's tag slug to a tag id
// (GET /wp-json/wp/v2/tags?slug=<slug>), then walk
// /wp-json/wp/v2/posts?tags=<id>&per_page=100&page=N in batches of 5,
// keeping posts titled "Chapter N of ...". Verified live 2026-12-06:
// tag the-amazing-son-in-law = id 1132; range-page chain walk only
// reaches ch 2383–6000 of 7,340, so the WP route is the complete one.
async function xperimentalhamidTagSlug(url) {
  const u = String(url);
  let m = u.match(/xperimentalhamid\.com\/tag\/([a-z0-9][a-z0-9\-]*)/i);
  if (m) return m[1];
  m = u.match(/chapter-(\d+)-of-([a-z0-9][a-z0-9\-]*?)-novel-/i);
  if (m) return m[2];
  m = u.match(/\/([a-z0-9][a-z0-9\-]*?)-novel-chapter-\d+/i);
  if (m) return m[1];
  m = u.match(/\/([a-z0-9][a-z0-9\-]*?)-chapter-\d+-to-\d+/i);
  if (m) return m[1];
  m = u.match(/chapter-\d+-to-\d+-of-([a-z0-9][a-z0-9\-]*?)-novel-/i);
  if (m) return m[1];
  const html = await smartGetText(u, 15000, 45000);
  const doc = parseHtml(html);
  for (const a of doc.querySelectorAll("a[href*=\"/tag/\"]")) {
    const tm = (a.getAttribute("href") || "").match(/\/tag\/([a-z0-9][a-z0-9\-]*)/i);
    if (tm) return tm[1];
  }
  throw new Error("XperimentalHamid: could not find the novel tag");
}

async function tocXperimentalhamid(url) {
  const slug = await xperimentalhamidTagSlug(url);
  const tags = await getJson(
    `https://xperimentalhamid.com/wp-json/wp/v2/tags?slug=${encodeURIComponent(slug)}`,
    15000
  );
  const tag = Array.isArray(tags) ? tags[0] : null;
  if (!tag?.id) throw new Error("XperimentalHamid: tag not found for " + slug);
  const byNum = new Map();
  const ranges = [];
  let page = 1;
  let done = false;
  while (!done && page <= 150) {
    const batch = [];
    for (let i = 0; i < 5 && page + i <= 150; i++) {
      batch.push(
        (async () => {
          const u = `https://xperimentalhamid.com/wp-json/wp/v2/posts?tags=${tag.id}&per_page=100&page=${page + i}`;
          try {
            return await getJson(u, 15000);
          } catch {
            try {
              return await getJson(u, 15000);
            } catch {
              // One failed page must not end the walk — later pages
              // still hold chapters (a transient failure used to stop
              // the walk at ~5,000 of 7,340 chapters).
              return null;
            }
          }
        })()
      );
    }
    const results = await Promise.all(batch);
    let lastShort = false;
    for (const posts of results) {
      if (!posts) continue;
      const list = Array.isArray(posts) ? posts : [];
      if (list.length < 100) lastShort = true;
      for (const p of list) {
        const title = ((p.title || {}).rendered || "")
          .replace(/<[^>]+>/g, "")
          .replace(/&#8211;|&#8212;|–|—/g, "-")
          .replace(/\s+/g, " ")
          .trim();
        // Individual chapter posts: "Chapter 7340 of The Amazing ...".
        const nm = title.match(/^Chapter (\d+) of /i);
        if (nm) {
          const num = Number(nm[1]);
          const link = (p.link || "").trim();
          if (!num || !link) continue;
          if (!byNum.has(num)) byNum.set(num, { url: link, title: `Chapter ${num}` });
          continue;
        }
        // Range posts: "Chapter 341 - 345 of The Amazing ..." — one
        // post holds 2–5 chapters. The early chapters (1–2382 of
        // Amazing Son in Law) exist ONLY as range posts.
        const rm = title.match(/^Chapter (\d+)\s*-\s*(\d+) of /i);
        if (rm) {
          const link = (p.link || "").trim();
          if (link) ranges.push({ start: Number(rm[1]), end: Number(rm[2]), url: link });
        }
      }
    }
    if (lastShort) done = true;
    page += batch.length;
  }
  // A range post's article contains all its chapters' text, so when a
  // range covers chapters the individual set lacks, keep the range post
  // and drop any individual posts inside that range (their text is
  // already in the range post — otherwise ch 51 would appear twice).
  const out = [];
  const coveredByRange = new Set();
  for (const r of ranges) {
    let needed = false;
    for (let n = r.start; n <= r.end; n++) {
      if (!byNum.has(n)) {
        needed = true;
        break;
      }
    }
    if (!needed) continue;
    for (let n = r.start; n <= r.end; n++) coveredByRange.add(n);
    out.push({ url: r.url, title: `Chapters ${r.start}–${r.end}`, _num: r.start });
  }
  for (const [num, e] of byNum) {
    if (!coveredByRange.has(num)) out.push({ ...e, _num: num });
  }
  out.sort((a, b) => a._num - b._num);
  const entries = out.map(({ url, title }) => ({ url, title }));
  if (!entries.length) throw new Error("XperimentalHamid: no chapters found");
  return entries;
}

// --- eFiction family (wpd.my build, 6 Dec 2026) ---
// 12 sites share one engine: story viewstory.php?sid=N (prefix
// /fanfiction/ on mtt + potionsandsnitches, /archive/ on walkingtheplank),
// chapters viewstory.php?sid=N&chapter=M, prose in #story — except siye
// (largest leaf <td>, no #story) and whofic (<span> inside
// div.col-12.box.BGWhite; the container also holds two
// <form><select name="chapter"> navs that would inject the full TOC twice
// into every chapter). Age gates are PER-STORY, never per-site: harvest
// warning/ageconsent from the story's own JS-confirm link and append to
// story + chapter URLs. Never use action=printable (returns stubs on
// psychfic/narutofic). Prose is often <br>-separated (0 <p>), so never
// require <p> elements. Sycophanthex hosts (chaos/lumos) time out ~1 in
// 4–5 fetches and lumos 401s intermittently — the fetch retries cover it.
// NOTE: when a page was served via the Lovable proxy, every href is
// rewritten as api/proxy?url=<encoded>; absoluteUrl() decodes it, so
// chapter= matching must run AFTER absoluteUrl, never on raw hrefs.
function efictionGate(html, sid) {
  if (!html || !sid) return "";
  const re = new RegExp("viewstory\\.php\\?sid=" + sid + "([^\"'\\s]*)", "g");
  let m;
  while ((m = re.exec(html))) {
    const tail = m[1].replace(/&amp;/g, "&");
    if (/[?&](warning|ageconsent)=/.test("?" + tail)) {
      const params = tail
        .split("&")
        .filter((p) => /^(warning|ageconsent)=/.test(p));
      if (params.length) return "&" + params.join("&");
    }
  }
  return "";
}

function efictionChapterLinks(doc, base, sid) {
  const byNum = new Map();
  // 1) The chapter-jump <select name="chapter"> is the authoritative list
  //    on eFiction 3.x skins (psychfic, mtt): option value = chapter number,
  //    text = "N. Title". The <a> list on those skins is only nav controls
  //    ("-", "+", "Next", printable) — no real chapter links at all — so
  //    link-only counting undercounts (psychfic 4376 is 7 chapters, not 2;
  //    mtt 6274 is 6, not 2). Option values are bare numbers on most skins;
  //    accept a full URL value too.
  doc.querySelectorAll("select[name=chapter] option").forEach((o) => {
    const val = (o.getAttribute("value") || "").trim();
    let num = null;
    if (/^\d+$/.test(val)) num = Number(val);
    else {
      const vm = val.match(/[?&]chapter=(\d+)/);
      if (vm) num = Number(vm[1]);
    }
    if (num === null) return;
    const title = textOf(o).replace(/^\d+\.\s*/, "").trim() || `Chapter ${num}`;
    const ch = new URL(base);
    ch.searchParams.set("sid", String(sid));
    ch.searchParams.set("chapter", String(num));
    ch.searchParams.delete("textsize");
    ch.searchParams.delete("index");
    ch.hash = "";
    byNum.set(num, { url: ch.href, title, _num: num });
  });
  // 2) Chapter links (older skins list chapters as <a> rows).
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(base, a.getAttribute("href") || "");
    if (!href.includes("viewstory.php") || href.includes("action=printable")) return;
    if (href.includes("textsize=")) return; // font-size controls, not chapters
    const m = href.match(/[?&]sid=(\d+)[^#]*[?&]chapter=(\d+)/);
    if (!m || m[1] !== String(sid)) return;
    const title = textOf(a);
    if (["-", "+", "Next", "Previous", "Chapter", "Story"].includes(title)) return;
    const num = Number(m[2]);
    if (byNum.has(num)) return; // the <select> title wins when both exist
    byNum.set(num, { url: href.split("#")[0], title: title || `Chapter ${num}`, _num: num });
  });
  return [...byNum.values()]
    .sort((x, y) => x._num - y._num)
    .map(({ url, title }) => ({ url, title }));
}

async function tocEfiction(url) {
  const u = new URL(url);
  const sid = u.searchParams.get("sid");
  if (!sid) throw new Error("eFiction: no story id (sid) in URL");
  let gate = "";
  for (const [k, v] of u.searchParams) {
    if (k === "warning" || k === "ageconsent") gate += `&${k}=${v}`;
  }
  const base = `${u.origin}${u.pathname}`;
  let html = await getText(url);
  let links = efictionChapterLinks(parseHtml(html), url, sid);
  if (!links.length) {
    // Gated story: the plain page is the warning interstitial with no
    // chapter links. Harvest the gate from its own JS-confirm link and
    // re-fetch gated (mtt, chaos, erosnsappho, whofic, gluttonyfiction).
    gate = gate || efictionGate(html, sid);
    if (!gate) {
      // The story page itself may be a JS shell (proxy) with no gate link;
      // harvest this story's gate from the site's browse pages instead
      // (efictionGate matches this sid specifically).
      const storyDir = u.pathname.slice(0, u.pathname.lastIndexOf("/") + 1);
      for (const cand of [u.origin + storyDir, u.origin + "/"]) {
        const html2 = await tryText(cand);
        if (!html2) continue;
        gate = efictionGate(html2, sid);
        if (gate) break;
      }
    }
    if (gate) {
      html = await getText(`${base}?sid=${sid}${gate}`);
      links = efictionChapterLinks(parseHtml(html), url, sid);
    }
  }
  if (!links.length) {
    // Sycophanthex skin also lists chapters under ?sid=N&index=1.
    try {
      const idxHtml = await getText(`${base}?sid=${sid}${gate}&index=1`);
      links = efictionChapterLinks(parseHtml(idxHtml), url, sid);
    } catch {}
  }
  if (!links.length) throw new Error("eFiction: no chapters found");
  // Gated stories need the gate on chapter URLs too (whofic chapters were
  // verified with &warning=Adult); ungated stories have gate === "".
  if (gate) {
    links = links.map((e) => ({
      url: /[?&](warning|ageconsent)=/.test(e.url) ? e.url : e.url + gate,
      title: e.title,
    }));
  }
  return links;
}

async function bodyEfiction(chapterUrl) {
  const u = new URL(chapterUrl);
  const host = u.hostname.replace(/^www\./, "");
  const sid = u.searchParams.get("sid");
  const hasGate = /[?&](warning|ageconsent)=/.test(chapterUrl);
  const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);
  const proseFrom = (doc) => {
    if (host.includes("siye.co.uk")) {
      // No #story here: prose is the largest LEAF <td> (no nested <td>).
      // The largest td overall is an outer wrapper with nav chrome.
      let best = null;
      let bestLen = 0;
      doc.querySelectorAll("td").forEach((td) => {
        if (td.querySelector("td")) return;
        const len = (td.textContent || "").trim().length;
        if (len > bestLen) {
          bestLen = len;
          best = td;
        }
      });
      if (best && bestLen >= 200) {
        stripInside(best, "script, style, ins, iframe");
        return sanitizeHtml(best.innerHTML);
      }
      return "";
    }
    if (host.includes("whofic.com")) {
      // Prose is the <span>; never the container (it holds two 495-option
      // chapter-select forms + a header div).
      return extractWithSelector(doc, "div.col-12.box.BGWhite > span");
    }
    return extractWithSelector(doc, "#story");
  };
  let raw = await smartGetText(chapterUrl, 20000, 75000);
  let html = proseFrom(parseHtml(raw));
  if ((!html || textLen(html) < 20) && !hasGate && sid) {
    // Possibly a gated chapter fetched without its gate: harvest it from
    // the interstitial and retry once.
    const gate = efictionGate(raw, sid);
    if (gate) {
      const gated = chapterUrl.includes("?")
        ? chapterUrl + gate
        : chapterUrl + "?" + gate.slice(1);
      raw = await smartGetText(gated, 20000, 75000);
      html = proseFrom(parseHtml(raw));
    }
  }
  if (!html || textLen(html) < 20) throw new Error("eFiction: chapter prose not found");
  return html;
}

// --- Bloodshedverse (bloodshedverse.com, eFiction 2.x) ---
// Story list: stories.php?go=chapters&no=N (N = story number = first read
// number). Read pages: stories.php?go=read&no=M, prose in .storytext.
// Each read page holds 1–2 chapters ("Chapters 1 and 2", "Chapter 11") —
// one TOC entry per read page, titled from its link text.
async function tocBloodshedverse(url) {
  const u = new URL(url);
  const no = u.searchParams.get("no");
  if (!no) throw new Error("Bloodshedverse: no story number in URL");
  let chaptersUrl = url;
  if (u.searchParams.get("go") === "read") {
    // A read page: find the chapters-list link on it.
    const doc = parseHtml(await getText(url));
    let found = "";
    doc.querySelectorAll("a[href]").forEach((a) => {
      if (found) return;
      const href = absoluteUrl(url, a.getAttribute("href") || "");
      if (href.includes("stories.php") && href.includes("go=chapters")) found = href;
    });
    chaptersUrl = found || `${u.origin}/stories.php?go=chapters&no=${no}`;
  } else if (u.searchParams.get("go") !== "chapters") {
    chaptersUrl = `${u.origin}/stories.php?go=chapters&no=${no}`;
  }
  const doc = parseHtml(await getText(chaptersUrl));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(chaptersUrl, a.getAttribute("href") || "");
    const m = href.match(/stories\.php\?go=read&no=(\d+)/);
    if (!m || seen.has(m[1])) return;
    seen.add(m[1]);
    out.push({ url: href.split("#")[0], title: textOf(a) || `Part ${out.length + 1}` });
  });
  if (!out.length) throw new Error("Bloodshedverse: no chapters found");
  return out;
}

// --- Fanfic singles (wpd.my build, 6 Dec 2026) ---

async function tocMediaminer(url) {
  const doc = parseHtml(await getText(url));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    if (!href.includes("/fanfic/c/") || seen.has(href)) return;
    seen.add(href);
    const title = textOf(a).replace(/\s*\(\s*Chapter \d+\s*\)\s*$/i, "").trim();
    out.push({ url: href, title: title || textOf(a) });
  });
  if (!out.length) throw new Error("MediaMiner: no chapters found");
  return out;
}

async function bodyMediaminer(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  // div#content opens with a ~700–900-char breadcrumb/title/author header,
  // and the header lives INSIDE the <article> too: an H1 breadcrumb
  // ("... ❯ <Story> ❯ ..."), a "[ A - All Readers ]" ratings div, and a
  // .post-meta div ("By: ..."). Drop those leading header children; the
  // prose div (75,694 chars on ch1) follows.
  const article = doc.querySelector("div#content article");
  let html = "";
  if (article) {
    for (const child of [...article.children]) {
      const t = (child.textContent || "").trim();
      const cls = child.getAttribute("class") || "";
      if (
        child.tagName === "H1" ||
        cls.includes("post-meta") ||
        /All Readers|❯/.test(t)
      ) {
        child.remove();
      } else break;
    }
    stripInside(article, "script, style, ins, iframe");
    html = sanitizeHtml(article.innerHTML);
  }
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    html =
      extractWithSelector(doc, "div#content article") ||
      extractWithSelector(doc, "div#content");
  }
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("MediaMiner: chapter prose not found");
  }
  return html;
}

// Ficbook (ficbook.net, React app): the story page /readfic/<id> is a
// contents page ("Содержание") listing parts as <li class="part"> links
// /readfic/<id>/<partId>#part_content (two links per part — the second is
// the #comments link, filtered out here). Part URLs are opaque internal
// ids, never /N (those 404). A oneshot's story page IS part 1 (h2
// "Часть N", .part_text present) — return it as the single chapter.
async function tocFicbook(url) {
  const m = String(url).match(/\/readfic\/([^/?#]+)/);
  if (!m) throw new Error("Ficbook: no story id in URL");
  const base = `https://ficbook.net/readfic/${m[1]}`;
  const doc = parseHtml(await getText(base));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("li.part a[href]").forEach((a) => {
    const href = absoluteUrl(base, a.getAttribute("href") || "");
    if (!href.includes("#part_content")) return;
    const clean = href.split("#")[0];
    if (seen.has(clean)) return;
    seen.add(clean);
    out.push({ url: clean, title: textOf(a) || `Part ${out.length + 1}` });
  });
  if (out.length) return out;
  if (doc.querySelector(".part_text")) {
    const h2 = doc.querySelector("h2");
    return [{ url: base, title: textOf(h2) || "Part 1" }];
  }
  throw new Error("Ficbook: no parts found");
}

async function tocFanfictionsFr(url) {
  let tocUrl = url.split("#")[0].replace(/\/$/, "");
  if (!tocUrl.endsWith("/chapters.html")) {
    const m = tocUrl.match(/^(https?:\/\/[^/]+\/fanfictions\/[^/]+\/\d+_[^/]+)/);
    if (!m) throw new Error("Fanfictions.fr: no story id in URL");
    tocUrl = `${m[1]}/chapters.html`;
  }
  const doc = parseHtml(await getText(tocUrl));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(tocUrl, a.getAttribute("href") || "");
    if (!href.endsWith("/lire.html") || seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, title: textOf(a) || `Chapter ${out.length + 1}` });
  });
  if (!out.length) throw new Error("Fanfictions.fr: no chapters found");
  return out;
}

async function tocFanficAuthors(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/([^/]+)\//);
  if (!m) throw new Error("FanficAuthors: no story slug in URL");
  const story = m[1];
  const indexUrl = `${u.origin}/${story}/index/`;
  const doc = parseHtml(await getText(indexUrl));
  const byNum = new Map();
  let epilogue = null;
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(indexUrl, a.getAttribute("href") || "");
    if (href.includes("/reviews/") || !href.includes(`/${story}/`)) return;
    const cm = href.match(/\/Chapter_(\d+)\//);
    if (cm) {
      const num = Number(cm[1]);
      if (!byNum.has(num)) {
        byNum.set(num, { url: href, title: textOf(a) || `Chapter ${num}`, _num: num });
      }
      return;
    }
    if (href.includes(`/${story}/Epilogue/`) && !epilogue) {
      epilogue = { url: href, title: textOf(a) || "Epilogue" };
    }
  });
  const out = [...byNum.values()]
    .sort((x, y) => x._num - y._num)
    .map(({ url, title }) => ({ url, title }));
  if (epilogue) out.push(epilogue);
  if (!out.length) throw new Error("FanficAuthors: no chapters found");
  return out;
}

async function bodyFanficAuthors(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const story = doc.querySelector("div.story");
  if (!story) throw new Error("FanficAuthors: chapter prose not found");
  // The chapter nav (Previous / Chapter 1..N / Epilogue / Next) sits INSIDE
  // div.story, top and bottom. Remove elements whose text is only nav
  // words, bottom-up so a nav container is judged after its links are gone.
  const NAV_SEQ = /^(\s*(Previous|Next|Chapter\s+\d+|Epilogue)\s*)+$/;
  for (const el of [...story.querySelectorAll("*")].reverse()) {
    if (NAV_SEQ.test(el.textContent || "")) el.remove();
  }
  stripInside(story, "script, style, ins, iframe");
  const html = sanitizeHtml(story.innerHTML);
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("FanficAuthors: chapter prose not found");
  }
  return html;
}

async function tocFictionalley(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^(\/authors\/[^/]+\/)([^/]+)\.html$/);
  if (!m) throw new Error("FictionAlley: no story file in URL");
  const dir = m[1];
  const slug = m[2];
  const doc = parseHtml(await getText(url));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    let hm;
    try {
      hm = new URL(href).pathname.match(/^(\/authors\/[^/]+\/)([^/]+)\.html$/);
    } catch {
      return;
    }
    if (!hm || hm[1] !== dir || hm[2] === slug || !hm[2].startsWith(slug)) return;
    if (seen.has(href)) return;
    seen.add(href);
    const num = Number((hm[2].match(/(\d+)/) || [])[1] || 0);
    out.push({ url: href, title: textOf(a) || hm[2], _num: num, _name: hm[2] });
  });
  out.sort((x, y) => x._num - y._num || x._name.localeCompare(y._name));
  if (!out.length) throw new Error("FictionAlley: no chapter files found");
  return out.map(({ url, title }) => ({ url, title }));
}

async function tocLcfanfic(url) {
  const doc = parseHtml(await getText(url));
  const h1 = doc.querySelector("h1");
  const title =
    textOf(h1) ||
    (doc.querySelector("title")?.textContent || "").replace(/\s+by\s+.*$/i, "").trim() ||
    "Story";
  return [{ url: url.split("#")[0], title }];
}

async function bodyLcfanfic(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const main = doc.querySelector("main");
  if (!main) throw new Error("Lcfanfic: chapter prose not found");
  // The story header (title, author, rating, summary, story size) sits
  // inside <main> at the top. Drop leading children while they look like
  // header lines; prose follows.
  for (const child of [...main.children]) {
    const t = (child.textContent || "").trim();
    if (
      child.tagName === "H1" ||
      t.length === 0 ||
      /^(Read in other|By\s)/i.test(t) ||
      /(Summary:|Story Size:|Rated:|Submitted:)/.test(t)
    ) {
      child.remove();
    } else break;
  }
  stripInside(main, "script, style, ins, iframe");
  const html = sanitizeHtml(main.innerHTML);
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("Lcfanfic: chapter prose not found");
  }
  return html;
}

async function tocPhoenixsong(url) {
  const doc = parseHtml(await getText(url));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll('select[name="chao"] option[value]').forEach((o) => {
    const href = absoluteUrl(url, o.getAttribute("value") || "");
    if (!href || seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, title: textOf(o) || `Chapter ${out.length + 1}` });
  });
  if (!out.length) throw new Error("PhoenixSong: no chapters found");
  return out;
}

async function bodyPhoenixsong(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const ps = [...doc.querySelectorAll("p")];
  if (!ps.length) throw new Error("PhoenixSong: chapter prose not found");
  // Prose is bare <p>s (direct children of <body> or singly wrapped in
  // <center>). Drop the leading metadata block (Author/Story/Rating/
  // Setting/Status/Reviews/Words: lines + leading --- separators) and keep
  // everything after, including short dialogue one-liners.
  const META = /^(Author|Story|Rating|Setting|Status|Reviews|Words):/;
  let i = 0;
  while (i < ps.length) {
    const t = (ps[i].textContent || "").trim();
    if (META.test(t) || t === "---") i++;
    else break;
  }
  const kept = ps.slice(i);
  if (!kept.length) throw new Error("PhoenixSong: chapter prose not found");
  const html = sanitizeHtml(kept.map((p) => `<p>${p.innerHTML}</p>`).join("\n"));
  if (html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("PhoenixSong: chapter prose not found");
  }
  return html;
}

async function tocPmdfanfiction(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/story\/([^/]+)/);
  if (!m) throw new Error("PMDFanfiction: no story slug in URL");
  const story = m[1];
  const storyUrl = `${u.origin}/story/${story}/`;
  const doc = parseHtml(await getText(storyUrl));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(storyUrl, a.getAttribute("href") || "").split("#")[0];
    const cm = href.match(/^https?:\/\/[^/]+\/story\/([^/]+)\/([^/]+)\/$/);
    if (!cm || cm[1] !== story || seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, title: textOf(a) || cm[2] });
  });
  if (!out.length) throw new Error("PMDFanfiction: no chapters found");
  return out;
}

async function tocStoriesOfArda(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/story\/(\d+)/);
  if (!m) throw new Error("StoriesOfArda: no story id in URL");
  const id = m[1];
  const doc = parseHtml(await getText(`${u.origin}/story/${id}`));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    if (!href.includes(`/story/${id}/chapter/`) || seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, title: textOf(a) || `Chapter ${out.length + 1}` });
  });
  if (!out.length) throw new Error("StoriesOfArda: no chapters found");
  return out;
}

async function tocTouchFluffyTail(url) {
  const doc = parseHtml(await getText(url));
  const h1 = doc.querySelector("h1");
  const title =
    textOf(h1) || (doc.querySelector("title")?.textContent || "").trim() || "Story";
  return [{ url: url.split("#")[0], title }];
}

async function tocReadonlymind(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/@([^/]+)\/([^/]+)/);
  if (!m) throw new Error("ReadonlyMind: no author/story in URL");
  const base = `${u.origin}/@${m[1]}/${m[2]}/`;
  const doc = parseHtml(await getText(base));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("section#chapter-list a[href]").forEach((a) => {
    const href = absoluteUrl(base, a.getAttribute("href") || "");
    if (!href.startsWith(base) || seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, title: textOf(a) || `Chapter ${out.length + 1}` });
  });
  if (out.length) return out;
  // Fallback: chapters are sequential /N/ — probe until the first 404.
  for (let n = 1; n <= 100; n++) {
    const chapterUrl = `${base}${n}/`;
    try {
      await getText(chapterUrl);
    } catch (e) {
      if (e?.status === 404) break;
      if (out.length) throw new Error("Incomplete chapter list: a chapter page could not be loaded — please try again");
      break;
    }
    out.push({ url: chapterUrl, title: `Chapter ${n}` });
  }
  if (!out.length) throw new Error("ReadonlyMind: no chapters found");
  return out;
}

async function bodyReadonlymind(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const article = doc.querySelector("article");
  if (!article) throw new Error("ReadonlyMind: chapter prose not found");
  // <article> opens with a header block (title / chapter / author / tags).
  // Drop a leading <header> and any leading child carrying the tags line,
  // and strip the <nav> elements (one before the epigraph, one after the
  // prose — "First chapter / Story index / Next chapter >") as well.
  // (Every page's <h1> is literally "Age verification required" — not the
  // title; use <title> for that instead.)
  for (const child of [...article.children]) {
    const t = (child.textContent || "").trim();
    if (child.tagName === "HEADER" || /Tags:/.test(t) || t === "Age verification required") {
      child.remove();
    } else break;
  }
  stripInside(article, "script, style, ins, iframe, nav");
  const html = sanitizeHtml(article.innerHTML);
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("ReadonlyMind: chapter prose not found");
  }
  return html;
}

async function tocAdultFanfiction(url) {
  const u = new URL(url);
  const no = u.searchParams.get("no");
  if (!no) throw new Error("AdultFanfiction: no story number in URL");
  const base = `${u.origin}${u.pathname}?no=${no}`;
  const doc = parseHtml(await getText(base));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("select.chapter-select option[value]").forEach((o) => {
    const v = (o.getAttribute("value") || "").trim();
    if (!v || seen.has(v)) return;
    seen.add(v);
    out.push({ url: `${base}&chapter=${v}`, title: textOf(o) || `Chapter ${v}` });
  });
  if (!out.length) throw new Error("AdultFanfiction: no chapters found");
  return out;
}

// --- Fanfic partials (wpd.my build, 6 Dec 2026) ---
// Each ships with its caveat handled honestly; see the per-site comments.

// Moboreader: free chapters are 1–5 of 236; ch 6+ are coin-locked. Chapter
// ids are opaque — harvest them from the bookDetail TOC links, never
// construct them. Only ~41 chapter links are listed (1–40 + 236).
async function tocMoboreader(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/bookDetail\/(\d+)/);
  if (!m) throw new Error("Moboreader: no book id in URL");
  const bookId = m[1];
  const doc = parseHtml(await getText(url));
  const byNum = new Map();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    const cm = href.match(/\/readBook\/(\d+)\/(\d+)\//);
    if (!cm || cm[1] !== bookId) return;
    const title = textOf(a);
    const nm = title.match(/Chapter\s+(\d+)/i);
    const num = nm ? Number(nm[1]) : byNum.size + 1;
    if (!byNum.has(num)) {
      byNum.set(num, { url: href, title: title || `Chapter ${num}`, _num: num });
    }
  });
  const out = [...byNum.values()]
    .sort((x, y) => x._num - y._num)
    .map(({ url, title }) => ({ url, title }));
  if (!out.length) throw new Error("Moboreader: no chapters found");
  return out;
}

async function bodyMoboreader(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  // Locked chapters still render a ~110-char teaser inside .chapter-content
  // — never ship it. Detection MUST use the lock markers: the words
  // locked/unlock/coin/purchase/vip appear on free pages too (i18n strings
  // embedded in every page), so word matching is useless.
  if (
    doc.querySelector("div.lock-content") ||
    doc.querySelector(".chapter-content.lock-chapter") ||
    (doc.body && (doc.body.textContent || "").includes("—— locked chapter ——"))
  ) {
    const e = new Error(
      "Moboreader: this chapter is locked (coins/app required) — only chapters 1–5 are free"
    );
    e.lockedChapter = true;
    throw e;
  }
  const html = extractWithSelector(doc, ".chapter-content");
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("Moboreader: chapter prose not found");
  }
  return html;
}

// Anystories: the book page lists only ~13 /chapters/ links server-side
// (ch1, ch2, latest 10). Derive the chapter URL pattern from a real link,
// then enumerate 1..total (total from the "159Chapters" text). ch160+
// returns a "JavaScript is disabled" stub with no <article> — the stop
// signal, never enumerated because the total caps the range.
async function tocAnystories(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  let prefix = "";
  doc.querySelectorAll("a[href]").forEach((a) => {
    if (prefix) return;
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    const m = href.match(/^(.*\/chapters\/)\d+\/?$/);
    if (m) prefix = m[1];
  });
  const totalMatch = ((doc.body && doc.body.textContent) || html).match(/(\d+)\s*Chapters/);
  const total = totalMatch ? Number(totalMatch[1]) : 0;
  if (prefix && total > 0) {
    const out = [];
    for (let n = 1; n <= total; n++) {
      out.push({ url: `${prefix}${n}`, title: `Chapter ${n}` });
    }
    return out;
  }
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(url, a.getAttribute("href") || "");
    if (!/\/chapters\/\d+/.test(href) || seen.has(href)) return;
    seen.add(href);
    out.push({ url: href, title: textOf(a) || `Chapter ${out.length + 1}` });
  });
  if (!out.length) throw new Error("Anystories: no chapters found");
  return out;
}

async function bodyAnystories(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const article = doc.querySelector("article");
  if (!article) throw new Error("Anystories: chapter prose not found");
  // <article> holds the prose DIV (class "mb-4 overflow-hidden") plus a
  // "Next Chapter" nav DIV and a fixed chapter-list sidebar DIV (~2,353
  // chars: "Chapters1. Chapter 1 … 159. Bonus Chapter" + "Zoom outZoom
  // in" — note, no space after "Chapters"). Take the prose DIV only.
  // NOTE: chapters 7+ are truncated SERVER-SIDE (only ~310 chars of prose,
  // ending mid-sentence) — no selector recovers the rest; the chapter
  // ships as-is and the truncation is documented.
  let prose = null;
  for (const child of [...article.children]) {
    if (child.tagName === "DIV" && (child.getAttribute("class") || "").includes("overflow-hidden")) {
      prose = child;
      break;
    }
  }
  if (!prose) {
    for (const child of [...article.children]) {
      if (child.tagName === "DIV") {
        prose = child;
        break;
      }
    }
  }
  if (!prose) throw new Error("Anystories: chapter prose not found");
  // Drop any promo/list chrome nested inside the prose DIV.
  for (const div of [...prose.querySelectorAll("div")]) {
    const t = (div.textContent || "").trim();
    if (t.includes("Continue Reading in App") || t.includes("Zoom outZoom in")) {
      div.remove();
    }
  }
  stripInside(prose, "script, style, ins, iframe");
  const html = sanitizeHtml(prose.innerHTML);
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("Anystories: chapter prose not found");
  }
  return html;
}

// Fictionmania: no per-story TOC and no next/part links — chapters are
// separate storyIDs. One URL = one chapter; body is a single <pre>.
async function tocFictionmania(url) {
  const doc = parseHtml(await getText(url));
  const title =
    (doc.querySelector("title")?.textContent || "")
      .replace(/^FictionMania Story:\s*/i, "")
      .trim() || "Story";
  return [{ url: url.split("#")[0], title }];
}

// Masseffect2 (uCoz): no central TOC — walk the prev/next graph from the
// pasted chapter (BFS, both directions from every page found, visited-set,
// cap 1000 pages). The links are NOT self-consistent: 5296's next points
// back to 5294 (2-cycle) and its prev leaves the story, and the last
// chapter (5314, "30.5") is the target of NO next link — it is only found
// when the user pastes it (or a later chapter). Every step is validated
// (same /publ/<section>-<id> prefix AND articleBody present). ORDER BY
// THE CHAPTER NUMBER in <title> ("Второй шанс. 30.N"), never by walk order.
async function tocMasseffect2(url) {
  const u = new URL(url);
  const m = u.pathname.match(/^\/publ\/((?:\d+-){2}\d+)-(\d+)$/);
  if (!m) throw new Error("Masseffect2: no /publ/ chapter id in URL");
  const section = `/publ/${m[1]}`;
  const startUrl = `${u.origin}${u.pathname}`;
  const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);
  const readPage = async (pageUrl) => {
    let html = "";
    try {
      html = await getText(pageUrl);
    } catch {
      return null;
    }
    const doc = parseHtml(html);
    const body = doc.querySelector("div[itemprop=articleBody]");
    if (!body || textLen(body.innerHTML) < 100) return null;
    const title = (doc.querySelector("title")?.textContent || "").trim();
    const numMatch = title.match(/(\d+(?:\.\d+)?)\s*$/);
    let prev = null;
    let next = null;
    doc.querySelectorAll("a[href]").forEach((a) => {
      const t = (a.textContent || "").trim();
      if (t !== "Предыдущая глава" && t !== "Следующая глава") return;
      const href = absoluteUrl(pageUrl, a.getAttribute("href") || "");
      let p;
      try {
        p = new URL(href).pathname;
      } catch {
        return;
      }
      if (!p.startsWith(section + "-")) return;
      if (t === "Предыдущая глава") prev = `${u.origin}${p}`;
      else next = `${u.origin}${p}`;
    });
    return {
      url: pageUrl,
      title: title || pageUrl,
      num: numMatch ? Number(numMatch[1]) : null,
      prev,
      next,
    };
  };
  const pages = new Map();
  const visited = new Set();
  // BFS over the prev/next graph: the links are not self-consistent (a
  // 2-cycle, a prev that leaves the story, a last chapter no next link
  // points to), so a backward-then-forward walk misses chapters that are
  // only reachable via a prev link found during the forward phase (and
  // vice versa). BFS from the pasted URL follows both directions from
  // every page found and reaches the whole connected component.
  const queue = [startUrl];
  while (queue.length && pages.size < 1000) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    const page = await readPage(cur);
    if (!page) continue;
    pages.set(page.url, page);
    for (const nxt of [page.prev, page.next]) {
      if (nxt && !visited.has(nxt) && !queue.includes(nxt)) queue.push(nxt);
    }
  }
  const out = [...pages.values()];
  out.sort((a, b) => {
    if (a.num != null && b.num != null) return a.num - b.num;
    if (a.num != null) return -1;
    if (b.num != null) return 1;
    return 0;
  });
  if (!out.length) throw new Error("Masseffect2: no chapters found");
  return out.map(({ url, title }) => ({ url, title }));
}

// TrekFanfiction: no chapter list and no next-post link exists on these
// posts (verified) — one post = one chapter. A next-post link is followed
// if one ever appears (bounded), so the walk is a no-op in practice.
async function tocTrekfanfiction(url) {
  const doc = parseHtml(await getText(url));
  const h1 = doc.querySelector("h1");
  const title =
    textOf(h1) || (doc.querySelector("title")?.textContent || "").trim() || "Story";
  const out = [{ url: url.split("#")[0], title }];
  const seen = new Set([out[0].url]);
  let d = doc;
  let cur = out[0].url;
  for (let step = 0; step < 200; step++) {
    const next = d.querySelector(
      ".nav-next a[href], .post-navigation a[rel=next][href], a[rel=next][href]"
    );
    if (!next) break;
    const href = absoluteUrl(cur, next.getAttribute("href") || "").split("#")[0];
    if (!href || seen.has(href)) break;
    seen.add(href);
    out.push({ url: href, title: textOf(next) || href });
    cur = href;
    d = parseHtml(await getText(cur));
  }
  return out;
}

async function bodyTrekfanfiction(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const entry = doc.querySelector(".entry-content");
  if (!entry) throw new Error("TrekFanfiction: chapter prose not found");
  // The prose is followed inside .entry-content by a comments CSS block
  // (#wpdevar_comment_1 rules) and a "Share this:" link block — remove
  // them before saving.
  stripInside(
    entry,
    "script, style, ins, iframe, .sharedaddy, .sd-sharing, [class*='wpdevar'], [id*='wpdevar']"
  );
  for (const el of [...entry.querySelectorAll("*")].reverse()) {
    const t = el.textContent || "";
    if (
      (t.includes("#wpdevar_comment_1") || t.trim().startsWith("Share this:")) &&
      t.length < 2000
    ) {
      el.remove();
    }
  }
  const html = sanitizeHtml(entry.innerHTML);
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("TrekFanfiction: chapter prose not found");
  }
  return html;
}

// UtopiaStories: single-page stories; fetch the story URL directly (never
// /, which is the 18+ splash). The text container has no class/id: take
// the <div> with the largest text length, then join its <p> elements —
// that excludes the <script> at its head and the ~190-char copyright
// footer at its tail.
async function tocUtopiastories(url) {
  const doc = parseHtml(await getText(url));
  const title = (doc.querySelector("title")?.textContent || "").trim() || "Story";
  return [{ url: url.split("#")[0], title }];
}

async function bodyUtopiastories(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  let best = null;
  let bestLen = 0;
  doc.querySelectorAll("div").forEach((d) => {
    const len = (d.textContent || "").trim().length;
    if (len > bestLen) {
      bestLen = len;
      best = d;
    }
  });
  if (!best || bestLen < 200) throw new Error("UtopiaStories: chapter prose not found");
  const ps = [...best.querySelectorAll("p")];
  let html = "";
  if (ps.length) {
    html = sanitizeHtml(ps.map((p) => `<p>${p.innerHTML}</p>`).join("\n"));
  } else {
    stripInside(best, "script, style, ins, iframe");
    html = sanitizeHtml(best.innerHTML);
  }
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("UtopiaStories: chapter prose not found");
  }
  return html;
}

// AsexStories: no chapter list and no next/part links — one URL = one
// chapter; body is div.story-block.
async function tocAsexstories(url) {
  const doc = parseHtml(await getText(url));
  const title = (doc.querySelector("title")?.textContent || "").trim() || "Story";
  return [{ url: url.split("#")[0], title }];
}

// --- Novelight (novelight.net) ---
async function tocHoneyfeed(url) {
  const m = new URL(url).pathname.match(/\/novels\/(\d+)/);
  if (!m) throw new Error("No Honeyfeed novel id in URL");
  const id = m[1];
  const base = "https://www.honeyfeed.fm";
  const doc = parseHtml(await getText(`${base}/novels/${id}/chapters`));
  const byId = new Map();
  doc.querySelectorAll("a[href]").forEach((a) => {
    // Heroku egress may serve this page via the Lovable proxy, which
    // percent-encodes every link (e.g. %2Fchapters%2F123); decode first
    // so the chapter pattern matches both direct and proxied pages.
    let href = a.getAttribute("href") || "";
    try { href = decodeURIComponent(href); } catch { /* keep raw href */ }
    const mm = href.match(/\/chapters\/(\d+)/);
    if (!mm) return;
    const num = Number(mm[1]);
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!byId.has(num)) byId.set(num, { url: `${base}/chapters/${num}`, title });
  });
  // Numeric ids increase chronologically, so ascending order is the book order.
  return [...byId.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([num, entry], i) => ({ url: entry.url, title: entry.title || `Chapter ${i + 1}` }));
}

async function tocMtlnovel(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const slug = parts[1];
  if (!slug) throw new Error("No MTLNovel.me slug in URL");
  const doc = parseHtml(await getText(`https://mtlnovel.me/ajax/chapters/?slug=${encodeURIComponent(slug)}`));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href") || "";
    if (!href.startsWith("/read/")) return;
    const abs = absoluteUrl(url, href);
    if (seen.has(abs)) return;
    seen.add(abs);
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    out.push({ url: abs, title });
  });
  return out;
}

async function tocWntl(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const id = parts[1];
  if (!id) throw new Error("No WNTL novel id in URL");
  const data = await getJson(`https://wntl.net/api/chapters/${encodeURIComponent(id)}`);
  return (data?.chapters || []).map((c) => ({
    url: `https://wntl.net/read/${id}/${c.id}`,
    title: c.title || `Chapter ${c.number}`,
  }));
}

async function tocNovelnow(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const story = parts[1] || "";
  const id = story.split("_").pop();
  if (!id) throw new Error("No NovelNow book id in URL");
  const data = await getJson(
    `https://api.lyramob.com/v1/chapters/${encodeURIComponent(id)}?risk=5&country=us&product=novelfun`
  );
  const chapters = data?.data?.chapters || data?.chapters || [];
  const slugOf = (name) =>
    String(name || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  return chapters.map((c) => ({
    url: `https://www.novelnow.com/story/${story}/${slugOf(c.name)}_${c.id}`,
    title: c.name || `Chapter`,
  }));
}

function markdownToHtml(md) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const blocks = String(md || "")
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  return blocks
    .map((b) => {
      if (/^#{1,3}\s/.test(b)) return `<h3>${esc(b.replace(/^#{1,3}\s*/, ""))}</h3>`;
      return `<p>${esc(b).replace(/\n/g, "<br/>")}</p>`;
    })
    .join("\n");
}

async function bodyWntl(chapterUrl) {
  const parts = new URL(chapterUrl).pathname.split("/").filter(Boolean);
  const novel = parts[1];
  const chapterId = parts[2];
  let text = await getText(`https://wntl.net/api/chapter-content/${novel}/${chapterId}.md`);
  if (text.trim().startsWith("{")) {
    // Fall back to the chapter object's file field when the id.md guess misses.
    const obj = await getJson(`https://wntl.net/api/chapters/${novel}/${chapterId}`);
    const file = obj?.chapter?.file;
    if (file) text = await getText(`https://wntl.net/api/chapter-content/${novel}/${file}`);
  }
  return markdownToHtml(text);
}

const NOVELNOW_CONTENT_KEY = "$+(hT5-?#k8D^*N3";

async function bodyNovelnow(chapterUrl) {
  const parts = new URL(chapterUrl).pathname.split("/").filter(Boolean);
  const story = parts[1] || "";
  const chapterName = parts[2] || "";
  const bookId = story.split("_").pop();
  const chapterId = chapterName.split("_").pop();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const r = await fetch(
      `https://s.lyramob.com/content/${bookId}/${chapterId}?risk=5&country=us&product=novelfun`,
      { headers: { "User-Agent": "Mozilla/5.0" }, signal: ctrl.signal }
    );
    const buf = Buffer.from(await r.arrayBuffer());
    const out = Buffer.alloc(buf.length);
    for (let i = 0; i < buf.length; i++) out[i] = buf[i] ^ NOVELNOW_CONTENT_KEY.charCodeAt(i % NOVELNOW_CONTENT_KEY.length);
    const text = out.toString("utf8");
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return text
      .split(/\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => `<p>${esc(line)}</p>`)
      .join("\n");
  } finally {
    clearTimeout(timer);
  }
}

async function tocMtlNovel(url) {
  // Dedicated (not a siteConfigs entry) on purpose: the generic staged path
  // runs its AI chapter filter over this site's list and drops real chapters
  // (verified: 168 on the page, 165 out of the generic path, chapter 1 gone).
  const doc = parseHtml(await getText(url));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll(".ch-list a.ch-link").forEach((a) => {
    const abs = absoluteUrl(url, a.getAttribute("href"));
    if (seen.has(abs)) return;
    seen.add(abs);
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    out.push({ url: abs, title });
  });
  return out;
}

async function tocNovelight(url) {
  const html = await getText(url);
  const origin = new URL(url).origin;

  const matches = [...html.matchAll(/href=["']([^"']+)["']/gi)].map(m => unwrapProxyUrl(m[1]));
  const chapterUrls = Array.from(new Set(matches.filter(u => u && u.includes("/book/chapter/"))));

  const pageItems = chapterUrls.map(u => {
    const chapterId = u.match(/chapter\/(\d+)/)?.[1] || "";
    return {
      url: absoluteUrl(origin, u),
      title: chapterId ? `Chapter ${chapterId}` : "Chapter"
    };
  });

  pageItems.reverse();
  return dedupeByUrl(pageItems);
}

async function bodyNovelight(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const content = extractWithSelector(doc, '.chapter-text, .chapter-text__limit, .chapter-text__place, #chapter-content, article');
  if (content && content.replace(/<[^>]+>/g, '').trim().length > 30) {
    return content;
  }
  const chapterId = url.match(/chapter\/(\d+)/)?.[1];
  if (chapterId) {
    try {
      const origin = new URL(url).origin;
      const apiUrl = `${origin}/book/ajax/read-chapter/${chapterId}`;
      const res = await httpGet(apiUrl, { "X-Requested-With": "XMLHttpRequest" });
      const json = await res.json();
      const c = json?.content || "";
      if (c && c.replace(/<[^>]+>/g, "").trim().length > 30) return c;
    } catch {}
  }
  return content;
}

/** Hosts covered by the dedicated parsers above (used by supportedDomains). */
const MAJOR_DOMAINS = [
  "novelight.net",
  "scribblehub.com",
  "fanfiction.net",
  "fictionpress.com",
  "pandanovel.co",
  "readnovelfull.com",
  "wuxiaworld.site",
  "wuxiaworld.com",
  "sonicmtl.com",
  "hiraethtranslation.com",
  "wetriedtls.com",
  "mvlempyr.com",
  "wuxiabox.com",
  "novgo.net",
  "69shuba.com",
  "ptwxz.com",
  // New sites
  "inkitt.com",
  "literotica.com",
  "akknovel.com",
  "gravitytales.com",
  "lunoxscans.com",
  "readnovel.eu",
  "sites.google.com",
  "wuxiadreams.com",
  "mubooks.com",
  "read-novel.com",
  "realmread.com",
  "novelarchive.st",
  // Fanfic sites (wpd.my build, 6 Dec 2026)
  "psychfic.com",
  "siye.co.uk",
  "midnightwhispers.net",
  "mtt.just-once.net",
  "narutofic.org",
  "potionsandsnitches.org",
  "chaos.sycophanthex.com",
  "erosnsappho.sycophanthex.com",
  "walkingtheplank.org",
  "whofic.com",
  "gluttonyfiction.com",
  "lumos.sycophanthex.com",
  "bloodshedverse.com",
  "forums.spacebattles.com",
  "althistory.com",
  "mediaminer.org",
  "ficbook.net",
  "fanfictions.fr",
  "fanficauthors.net",
  "fictionalley-archive.org",
  "lcfanfic.com",
  "phoenixsong.net",
  "pmdfanfiction.com",
  "storiesofarda.com",
  "touchfluffytail.org",
  "readonlymind.com",
  "adult-fanfiction.org",
  "moboreader.com",
  "anystories.app",
  "fictionmania.tv",
  "masseffect2.in",
  "trekfanfiction.net",
  "utopiastories.com",
  "asexstories.com",
];

/** Chapter-body selectors for the dedicated sites, tried in order. */
const MAJOR_BODY_SELECTORS = {
  parahumans: ".entry-content",
  scribblehub: "div#chp_raw, div.chp_raw, div.fic_row",
  fanfiction: "div.storytext, #storytext",
  lightnovelworld: "#chapter-container, div.chapter-content, .chapter-container",
  ranobes: "div#arrticle, .story, #dle-content .text-story",
  webnovel: "div.chapter_content, .cha-words, .cha-content",
  readnovelfull: "#chr-content, #chapter-content, div.chapter-content",
  madara: "div.reading-content .text-left, div.reading-content, div.entry-content, .text-left",
  novelcool: ".chapter-content, .text-content, #chapterContent, .reading-content",
  allnovelfull: ".chr-c, #chapter-content, .reading-content, div.chapter-content",
  syosetu: "#novel_honbun, .p-novel__body, div#novel_color",
  kakuyomu: ".widget-episodeBody, .js-episode-body, article.widget-episodeBody",
  wuxiaworld_eu: "#chapter-content, .reader-text",
  alphapolis: "div#novelBody",
  libread: "div#article, div.txt",
  naver: "div.viewer_container",
  novelceo: "#chr-content, #chapter-content, div.chapter-content, .chapter-c",
  nineheavens: "article.chapter__article",
  lnmtl: "div.chapter-body",
  novelbinmirror: "#chr-content, #chapter-content, div.chapter-content, .chapter-c, #chapterContent",
  ttshu8: "div.content",
  wuxiaclick: "#chapterText",
  xpaoshuba: "div#content, div.content",
  tigertl: "div.entry-content",
  universalnovel: ".entry-content",
  wtnovels: "div.entry-content, div.post-content",
  twkan: "#txtcontent0",
  novel543: "div.chapter-content",
  novelingua: ".entry-content, article",
  scifistories: "article",
  ontimestory: "div.post-content, div.entry-content",
  asianovel: "#chapter-content",
  sonako: "div.mw-content-ltr",
  readingpia: "div#chapter-body, div.chapter-body",
  neobook: "div.book-text, article",
  truyennhabo: "article.blog, article",
  ilwxsm: "div.content",
  piaotia: "body",
  quanben: "div#content",
  woopread: "div[id^='chapter']",
  tomotranslations: "section.entry, .entry-content",
  shmtranslations: "article .entry-content, .entry-content",
  novelversetl: "article .entry-content, .entry-content",
  zirusmusings: "article, .chapter-content, main",
  metanovel: "#content",
  pawread: "#chapter_item",
  teanovel: "div.prose",
  wetriedtls: "div.entry-content, #chaptercontent, article, main",
  bakatsuki: ".mw-parser-output",
  xenforo: "article.message-body .bbWrapper, .message-body .bbWrapper, .message-userContent",
  creativenovels: ".entry-content, .chapter-content, article .post-content",
  nextjs: ".chapter-content, .reader-content, main article",
  novelhi: "#chr-content, #chapter-content, div.chapter-content",
  foxteller: "article",
  lightnovelpub: "#chapter-content, .chapter-content, .chapter-body",
  asianfanfics: ".story-body, .chapter-text, .container .text",
  jjwxc: "div.noveltext, #noveltext, .readtxt",
  pixivnovel: "section.novel-text, .works-display, p",
  storiesonline: "#chapter_body, .chapter-text, div#story",
  ficwad: ".storytext, #story, .storyBody",
  volarenovels: ".entry-content, .chapter-content, article .post-content",
  gravitytales: ".entry-content, .chapter-content, article",
  // New sites
  wuxiaworld: ".chapter-content, #chapter-content, .cha-words, article .content",
  readlightnovel: ".chapter-content, #chapter-content, .desc, .novel-body",
  knoxt: ".entry-content, .chapter-content, article .post-content",
  chrysanthemumgarden: ".entry-content, .chapter-content, article",
  genesistranslations: ".entry-content, .chapter-content, article",
  novelnest: "#chr-content, #chapter-content, div.chapter-content",
  novelmtl: ".chapter-content, #chapter-content, .text-content",
  novelstar: "#chr-content, #chapter-content, div.chapter-content",
  akknovel: "#chr-content, .chapter-content, #chapter-content",
  "69shuba": "#content, #booktxt, .booktxt, .readcontent",
  uukanshu: "#content, #booktxt, .booktxt, .content",
  // Fanfic sites (wpd.my build, 6 Dec 2026) — selector-only bodies.
  // Sites with stripping/walk logic use dedicated body functions instead.
  mediaminer: "div#content",
  ficbook: ".part_text",
  fanfictionsfr: "div#readarea",
  fictionalley: "main#content",
  pmdfanfiction: "#chapter-content",
  storiesofarda: "main",
  touchfluffytail: ".entry-content",
  adultfanfiction: "div.chapter-body",
  anystories: "article",
  fictionmania: "pre",
  masseffect2: "div[itemprop=articleBody]",
  asexstories: "div.story-block",
  bloodshedverse: ".storytext",
};

const MAJOR_SITES = [
  [/(^|\.)scribblehub\.com$/, "scribblehub"],
  [/(^|\.)(fanfiction|fictionpress)\.net$/, "fanfiction"],
  [/(^|\.)parahumans\.wordpress\.com$/, "parahumans"],
  [/(^|\.)fictionpress\.com$/, "fanfiction"],
  [/(^|\.)pandanovel\.co$/, "lightnovelworld"],
  [/(^|\.)mvlempyr\.(com|io)$/, "mvlempyr"],
  [/(^|\.)lunoxscans\.com$/, "lunox"],
  [/(^|\.)timotxt\.com$/, "timotxt"],
  [/(^|\.)wuxia\.click$/, "wuxiaclick"],
  [/(^|\.)piaotia\.com$/, "piaotia"],
  [/(^|\.)ptwxz\.com$/, "piaotia"],
  [/(^|\.)quanben\.io$/, "quanben"],
  [/(^|\.)woopread\.com$/, "woopread"],
  [/(^|\.)konkon\.ink$/, "konkon"],
  [/(^|\.)tomotranslations\.com$/, "tomotranslations"],
  [/(^|\.)shmtranslations\.com$/, "shmtranslations"],
  [/(^|\.)novelversetranslations\.com$/, "novelversetl"],
  [/(^|\.)zirusmusings\.net$/, "zirusmusings"],
  [/(^|\.)pawread\.com$/, "pawread"],
  [/(^|\.)teanovel\.com$/, "teanovel"],
  [/(^|\.)wetriedtls\.com$/, "wetriedtls"],
  [/(^|\.)ckandawrites\.online$/, "ckanda"],
  [/(^|\.)snoutandco\.ca$/, "snoutandco"],
  [/(^|\.)jonaxxstories\.com$/, "jonaxx"],
  [/(^|\.)tigertranslations\.org$/, "tigertl"],
  [/(^|\.)universalnovel\.com$/, "universalnovel"],
  [/(^|\.)wtnovels\.com$/, "wtnovels"],
  [/(^|\.)twkan\.com$/, "twkan"],
  [/(^|\.)novel543\.com$/, "novel543"],
  [/(^|\.)novelingua\.com$/, "novelingua"],
  [/(^|\.)scifistories\.com$/, "scifistories"],
  [/(^|\.)ontimestory\.eu$/, "ontimestory"],
  [/(^|\.)asianovel\.net$/, "asianovel"],
  [/(^|\.)sonako\.(fandom\.com|wikia\.com)$/, "sonako"],
  [/(^|\.)readingpia\.me$/, "readingpia"],
  [/(^|\.)neobook\.org$/, "neobook"],
  [/(^|\.)truyennhabo\.com$/, "truyennhabo"],
  [/(^|\.)ranobes\.com$/, "ranobes"],
  [/(^|\.)webnovel\.com$/, "webnovel"],
  [/(^|\.)(readnovelfull\.com|wuxiabox\.com)$/, "readnovelfull"],
    [
    /(^|\.)(wuxiaworld\.site|woopread\.com|sonicmtl\.com|hiraethtranslation\.com|wetriedtls\.com|mvlempyr\.com)$/,
    "madara",
  ],
  [/(^|\.)novelnice\.com$/, "novelnice"],
  [/(^|\.)novelfreely\.com$/, "novelfreely"],
  [/(^|\.)ncode\.syosetu\.com$/, "syosetu"],
  [/(^|\.)kakuyomu\.jp$/, "kakuyomu"],
  [/(^|\.)novelcool\.com$/, "novelcool"],
  [/(^|\.)allnovelfull\.(com|net)$/, "allnovelfull"],
  [/(^|\.)wuxiaworld\.eu$/, "wuxiaworld_eu"],
  [/(^|\.)baka-tsuki\.org$/, "bakatsuki"],
  [/(^|\.)alternatehistory\.com$/, "xenforo"],
  [/(^|\.)alphapolis\.co\.jp$/, "alphapolis"],
  [/(^|\.)libread\.com$/, "libread"],
  [/(^|\.)novel\.naver\.com$/, "naver"],
  [/(^|\.)novelceo\.com$/, "novelceo"],
  [/(^|\.)noveldrama\.org$/, "novelceo"],
  [/(^|\.)nineheavens\.org$/, "nineheavens"],
  [/(^|\.)ixdzs8\.com$/, "ixdzs8"],
  [/(^|\.)lnmtl\.com$/, "lnmtl"],
  [/(^|\.)novel-bin\.(com|net)$/, "novelbinmirror"],
  [/(^|\.)ttshu8\.com$/, "ttshu8"],
  [/(^|\.)xpaoshuba\.com$/, "xpaoshuba"],
  [/(^|\.)forum\.questionablequesting\.com$/, "xenforo"],
  [/(^|\.)creative-novels\.com$/, "creativenovels"],
  [/(^|\.)jjwxc\.net$/, "jjwxc"],
  [/(^|\.)novel\.pixiv\.net$/, "pixivnovel"],
  [/(^|\.)storiesonline\.net$/, "storiesonline"],
  [/(^|\.)ficwad\.com$/, "ficwad"],
  [/(^|\.)wuxiaworld\.com$/, "wuxiaworld"],
  [/(^|\.)inkitt\.com$/, "inkitt"],
  [/(^|\.)akknovel\.com$/, "readlightnovel"],
  [/(^|\.)literotica\.com$/, "literotica"],
  [/(^|\.)69shuba\.com$/, "69shuba"],
];

export function siteKey(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^www\./, "");
  if (host.includes("freewebnovel.com")) return "freewebnovel";
  if (host.includes("novelfire.") || host.includes("novelcake.") || host.includes("readfromhome.")) return "novelfire";
  if (host.includes("jadescrolls.com")) return "jadescrolls";
  if (host.includes("snowytranslations.com")) return "snowytranslations";
  if (host.includes("novgo.")) return "novgo";
  if (host.includes("zenithtls.com")) return "zenithtls";
  if (host.includes("hako.vn") || host.includes("docln.")) return "hako";
  if (host.includes("tianyabooks.com")) return "tianya";
  if (host.includes("novelbuddy.")) return "novelbuddy";
  if (host.includes("webnovelonline.com")) return "novelbuddy";
  if (host.includes("crescentmoon.blog") || host.includes("ikigainovels.wordpress.com")) return "crescentmoon";
  if (host.includes("novelarrow.com")) return "novelarrow";
  if (host.includes("readnovelfull.")) return "readnovelfull";
  if (host.includes("novelfull.net")) return "novelfullnet";
  if (host.includes("novelfull.com")) return "novelfullcom";
  if (host.includes("novelfull.")) return "novelfull";
  if (host.includes("wattpad.com")) return "wattpad";
  if (host.includes("novelhi.com")) return "novelhi";
  if (host.includes("foxteller.com")) return "foxteller";
  if (host === "m.88xiaoshuo.net") return "xpaoshuba";
  if (host === "m.ilwxs.com") return "ilwxsm";
  if (host === "m.metanovel.org") return "metanovel";
  if (host.includes("creative-novels.com")) return "creativenovels";
  if (host.includes("readnovelmtl.com")) return "readnovelmtl";
  if (host.includes("shanghaifantasy.com")) return "shanghaifantasy";
  if (host.includes("alicesw.")) return "alicesw";
  if (host.includes("matchanovels.com")) return "matchanovels";
  // New sites
  if (host === "wuxiaworld.com" || host.endsWith(".wuxiaworld.com")) return "wuxiaworld";
  if (host.includes("inkitt.com")) return "inkitt";
  if (host === "akknovel.com") return "readlightnovel";
  if (host.includes("literotica.com")) return "literotica";
  if (host.includes("69shuba.com")) return "69shuba";
  if (host.includes("novelight.net")) return "novelight";
  if (host.includes("honeyfeed.fm")) return "honeyfeed";
  if (host.includes("mtlnovel.me")) return "mtlnovel";
  if (host.includes("mtl-novel.com")) return "mtlnovelcom";
  if (host.includes("wntl.net")) return "wntl";
  if (host.includes("novelnow.com")) return "novelnow";
  if (host.includes("xiaxuenovels.xyz")) return "xiaxuenovels";
  if (host.includes("novelphoenix.com")) return "novelphoenix";
  if (host.includes("truyenfull.")) return "truyenfull";
  if (host.includes("skynovels.net")) return "skynovels";
  if (host.includes("chireads.com")) return "chireads";
  if (host.includes("novelfrance.fr")) return "novelfrance";
  if (host.includes("xperimentalhamid.com")) return "xperimentalhamid";
  // Fanfic sites (wpd.my build, 6 Dec 2026): generic eFiction family
  if (host.includes("psychfic.com")) return "efiction";
  if (host.includes("siye.co.uk")) return "efiction";
  if (host.includes("midnightwhispers.net")) return "efiction";
  if (host.includes("mtt.just-once.net")) return "efiction";
  if (host.includes("narutofic.org")) return "efiction";
  if (host.includes("potionsandsnitches.org")) return "efiction";
  if (host.includes("chaos.sycophanthex.com")) return "efiction";
  if (host.includes("erosnsappho.sycophanthex.com")) return "efiction";
  if (host.includes("walkingtheplank.org")) return "efiction";
  if (host.includes("whofic.com")) return "efiction";
  if (host.includes("gluttonyfiction.com")) return "efiction";
  if (host.includes("lumos.sycophanthex.com")) return "efiction";
  if (host.includes("bloodshedverse.com")) return "bloodshedverse";
  if (host.includes("spacebattles.com")) return "xenforo";
  if (host.includes("althistory.com")) return "xenforo";
  if (host.includes("mediaminer.org")) return "mediaminer";
  if (host.includes("ficbook.net")) return "ficbook";
  if (host.includes("fanfictions.fr")) return "fanfictionsfr";
  if (host.includes("fanficauthors.net")) return "fanficauthors";
  if (host.includes("fictionalley-archive.org")) return "fictionalley";
  if (host.includes("lcfanfic.com")) return "lcfanfic";
  if (host.includes("phoenixsong.net")) return "phoenixsong";
  if (host.includes("pmdfanfiction.com")) return "pmdfanfiction";
  if (host.includes("storiesofarda.com")) return "storiesofarda";
  if (host.includes("touchfluffytail.org")) return "touchfluffytail";
  if (host.includes("readonlymind.com")) return "readonlymind";
  if (host.includes("adult-fanfiction.org")) return "adultfanfiction";
  if (host.includes("moboreader.com")) return "moboreader";
  if (host.includes("anystories.app")) return "anystories";
  if (host.includes("fictionmania.tv")) return "fictionmania";
  if (host.includes("masseffect2.in")) return "masseffect2";
  if (host.includes("trekfanfiction.net")) return "trekfanfiction";
  if (host.includes("utopiastories.com")) return "utopiastories";
  if (host.includes("asexstories.com")) return "asexstories";
  if (host.includes("lncrawl.bitanon.dev")) return "lncrawl";
  if (host.includes("noveli.to")) return "noveli";
  if (host.includes("lightnovel.to")) return "lightnovelto";
  if (host.includes("readallnovel.online")) return "readallnovel";
  if (host.includes("novelroll.com")) return "novelroll";
  if (host.includes("novelping.com")) return "novelping";
  if (host.includes("readnovel.eu")) return "readnoveleu";
  if (host.includes("sites.google.com")) return "googlesites";
  if (host.includes("wuxiadreams.com")) return "wuxiadreams";
  if (host.includes("mubooks.com")) return "mubooks";
  if (host.includes("read-novel.com")) return "readnovel";
  if (host.includes("realmread.com")) return "realmread";
  if (host.includes("novelarchive.st")) return "novelarchive";

  for (const [re, key] of MAJOR_SITES) {
    if (re.test(host)) return key;
  }
  return "generic";
}

// --- JonaxxStories (jonaxxstories.com): WordPress comment machinery leaks
// into the swept TOC — the a.comment-reply-link "Reply" anchor
// (?replytocom={id}#respond, plus bare #respond self-links), #comment-
// permalinks, ?share= links, and
// /amp/ + /feed/ self-variants of a post URL. Filter them from whatever
// route produced the list (cleanup only; the book landing page carries no
// fuller list to walk).
function cleanJonaxxToc(items) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    let url = item.url || '';
    if (!url) continue;
    if (url.includes('replytocom') || url.includes('#comment-') || url.includes('#respond') || url.includes('?share=')) continue;
    url = url.replace(/\/(amp|feed)\/?$/, '/');
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ ...item, url });
  }
  return out;
}

/** Returns [{ url, title }]. */
// TOC through the Firecrawl session for hosts whose wall blocks even the
// table of contents (fanfiction.net). Heuristic link sweep on the fetched
// HTML, plus fanfiction.net's chapter-select dropdown.
async function firecrawlToc(tocUrl) {
  const host = new URL(tocUrl).hostname;
  const html = await firecrawlFetchHtml(tocUrl);
  const doc = parseHtml(html);
  if (/fanfiction\.net$/i.test(host)) {
    const m = tocUrl.match(/fanfiction\.net\/s\/(\d+)/i);
    const opts = [...doc.querySelectorAll("select#chap_select option, select[name='chapter'] option")];
    if (m && opts.length) {
      return opts.map((o, i) => ({
        url: `https://www.fanfiction.net/s/${m[1]}/${o.getAttribute("value") || i + 1}/`,
        title: (o.textContent || "").trim() || `Chapter ${i + 1}`,
      }));
    }
  }
  const swept = heuristicTocLinks(doc, tocUrl);
  if (swept.length) return swept;
  const e = new Error("Firecrawl session returned no chapter list");
  e.blocked = true;
  throw e;
}


// Premium/paywalled hosts are unsupported everywhere, enforced here so
// no endpoint or parser path can reach them (22 Dec 2026).
const PREMIUM_HOSTS = ["webnovel.com"];
export function assertNotPremium(url) {
  let host = "";
  try { host = new URL(String(url || "")).hostname.toLowerCase(); } catch { return; }
  if (PREMIUM_HOSTS.some((h) => host === h || host.endsWith("." + h))) {
    const e = new Error("Webnovel is a premium site — its chapters are paywalled, so we can't convert books from there. Please use a free site instead.");
    e.premiumSite = true;
    throw e;
  }
}

export async function fetchChapterLinks(tocUrl, linkSelector = "") {
  assertNotPremium(tocUrl);
  try {
    return await fetchChapterLinksInner(tocUrl, linkSelector);
  } catch (e) {
    if (e?.blocked && firecrawlHost(new URL(tocUrl).hostname)) {
      const items = await firecrawlToc(tocUrl);
      recordFetch("firecrawl");
      recordToc("firecrawl", items?.length || 0);
      return items;
    }
    recordToc("none", 0);
    throw e;
  }
}

async function fetchChapterLinksInner(tocUrl, linkSelector = "") {
  const key = siteKey(new URL(tocUrl).hostname);
  const isJonaxx = new URL(tocUrl).hostname.includes("jonaxxstories.com");
  const dedicated = async () => {
    switch (key) {
      case "freewebnovel":
        return tocFreeWebNovel(tocUrl);
      case "novelfire":
        return tocNovelFire(tocUrl);
      case "jadescrolls":
        return tocJadeScrolls(tocUrl);
      case "snowytranslations":
        return tocSnowyTranslations(tocUrl);
      case "novgo":
        return tocNovGo(tocUrl);
      case "novelbuddy":
        return tocNovelBuddy(tocUrl);
      case "lncrawl":
        return tocLncrawl(tocUrl);
      case "noveli":
        return tocNoveli(tocUrl);
      case "lightnovelto":
        return tocLightNovelTo(tocUrl);
      case "readallnovel":
        return tocReadAllNovel(tocUrl);
      case "novelroll":
        return tocNovelRoll(tocUrl);
      case "novelping":
        return tocNovelPing(tocUrl);
      case "readnoveleu":
        return tocReadNovelEu(tocUrl);
      case "googlesites":
        return tocGoogleSites(tocUrl);
      case "wuxiadreams":
        return tocWuxiadreams(tocUrl);
      case "mubooks":
        return tocMubooks(tocUrl);
      case "readnovel":
        return tocReadNovel(tocUrl);
      case "realmread":
        return tocRealmRead(tocUrl);
      case "novelarchive":
        return tocNovelArchive(tocUrl);
      case "crescentmoon":
        return tocCrescentMoon(tocUrl);
      case "novelarrow":
        return tocNovelArrow(tocUrl);
      case "novelfullnet":
      case "novelfullcom":
      case "novelfull":
        return tocNovelFull(tocUrl);
      case "wattpad":
        return tocWattpad(tocUrl);
      case "hako":
        return tocHako(tocUrl);
      case "tianya":
        return tocTianya(tocUrl);
      case "scribblehub":
        return tocScribbleHub(tocUrl);
      case "fanfiction":
        return tocFanFiction(tocUrl);
      case "parahumans":
        return tocParahumans(tocUrl);
      case "lightnovelworld":
        return tocLightNovelWorld(tocUrl);
      case "ranobes":
        return tocRanobes(tocUrl);
      case "webnovel":
        return tocWebnovel(tocUrl);
      case "readnovelfull":
        return tocReadNovelFull(tocUrl);
      case "madara":
        return tocMadara(tocUrl);
      case "novelnice":
        return tocNovelNice(tocUrl);
      case "novelfreely":
        return tocNovelFreely(tocUrl);
      case "novelcool":
        return tocNovelCool(tocUrl);
      case "allnovelfull":
        return tocAllNovelFull(tocUrl);
      case "syosetu":
        return tocSyosetu(tocUrl);
      case "novel18":
        return tocNovel18(tocUrl);
      case "kakuyomu":
        return tocKakuyomu(tocUrl);
      case "wuxiaworld_eu":
        return tocWuxiaWorldEu(tocUrl);
      case "bakatsuki":
        return tocBakaTsuki(tocUrl);
      case "alphapolis":
        return tocAlphapolis(tocUrl);
      case "libread":
        return tocLibread(tocUrl);
      case "naver":
        return tocNaver(tocUrl);
      case "novelceo":
        return tocNovelCeo(tocUrl);
      case "nineheavens":
        return tocNineHeavens(tocUrl);
      case "lnmtl":
        return tocLnmtl(tocUrl);
      case "novelbinmirror":
        return tocNovelBinMirror(tocUrl);
      case "ttshu8":
        return tocTtshu8(tocUrl);
      case "xpaoshuba":
        return tocXpaoshuba(tocUrl);
      case "ilwxsm":
        return tocIlwxsMobile(tocUrl);
      case "quanben":
        return tocQuanben(tocUrl);
      case "woopread":
        return tocWoopRead(tocUrl);
      case "metanovel":
        return tocMetanovel(tocUrl);
      case "konkon":
        return tocKonkon(tocUrl);
      case "tomotranslations":
        return tocTomoTranslations(tocUrl);
      case "shmtranslations":
        return tocShmTranslations(tocUrl);
      case "novelversetl":
        return tocNovelVerseTranslations(tocUrl);
      case "zirusmusings":
        return tocZirusMusings(tocUrl);
      case "pawread":
        return tocPawRead(tocUrl);
      case "teanovel":
        return tocTeanovel(tocUrl);
      case "wetriedtls":
        return tocWeTriedTls(tocUrl);
      case "ckanda":
        return tocCkandaWrites(tocUrl);
      case "snoutandco":
        return tocSnoutAndCo(tocUrl);
      case "jonaxx":
        return tocJonaxxStories(tocUrl);
      case "tigertl":
        return tocTigerTranslations(tocUrl);
      case "universalnovel":
        return tocUniversalNovel(tocUrl);
      case "wtnovels":
        return tocWtNovels(tocUrl);
      case "twkan":
        return tocTwkan(tocUrl);
      case "novel543":
        return tocNovel543(tocUrl);
      case "novelingua":
        return tocNovelingua(tocUrl);
      case "scifistories":
        return tocScifiStories(tocUrl);
      case "ontimestory":
        return tocOntimestory(tocUrl);
      case "asianovel":
        return tocAsianovel(tocUrl);
      case "sonako":
        return tocSonako(tocUrl);
      case "neobook":
        return tocNeobook(tocUrl);
      case "truyennhabo":
        return tocTruyenNhabo(tocUrl);
      case "mvlempyr":
        return tocMvlempyr(tocUrl);
      case "lunox":
        return tocLunox(tocUrl);
      case "timotxt":
        return tocTimotxt(tocUrl);
      case "wuxiaclick":
        return tocWuxiaClick(tocUrl);
      case "xenforo":
        return tocXenForo(tocUrl);
      case "creativenovels":
        return tocCreativeNovels(tocUrl);
      case "novelhi":
        return tocNovelHi(tocUrl);
      case "jjwxc":
        return tocJjwxc(tocUrl);
      case "pixivnovel":
        return tocPixivNovel(tocUrl);
      case "storiesonline":
        return tocStoriesOnline(tocUrl);
      case "ficwad":
        return tocFicwad(tocUrl);
      case "readnovelmtl":
        return tocReadNovelMtl(tocUrl);
      case "shanghaifantasy":
        return tocShanghaiFantasy(tocUrl);
      case "alicesw":
        return tocAlicesw(tocUrl);
      case "novelphoenix":
        return tocNovelphoenix(tocUrl);
      case "truyenfull":
        return tocTruyenfull(tocUrl);
      case "skynovels":
        return tocSkynovels(tocUrl);
      case "chireads":
        return tocChireads(tocUrl);
      case "novelfrance":
        return tocNovelFrance(tocUrl);
      case "xperimentalhamid":
        return tocXperimentalhamid(tocUrl);
      // Fanfic sites (wpd.my build, 6 Dec 2026)
      case "efiction":
        return tocEfiction(tocUrl);
      case "bloodshedverse":
        return tocBloodshedverse(tocUrl);
      case "mediaminer":
        return tocMediaminer(tocUrl);
      case "ficbook":
        return tocFicbook(tocUrl);
      case "fanfictionsfr":
        return tocFanfictionsFr(tocUrl);
      case "fanficauthors":
        return tocFanficAuthors(tocUrl);
      case "fictionalley":
        return tocFictionalley(tocUrl);
      case "lcfanfic":
        return tocLcfanfic(tocUrl);
      case "phoenixsong":
        return tocPhoenixsong(tocUrl);
      case "pmdfanfiction":
        return tocPmdfanfiction(tocUrl);
      case "storiesofarda":
        return tocStoriesOfArda(tocUrl);
      case "touchfluffytail":
        return tocTouchFluffyTail(tocUrl);
      case "readonlymind":
        return tocReadonlymind(tocUrl);
      case "adultfanfiction":
        return tocAdultFanfiction(tocUrl);
      case "moboreader":
        return tocMoboreader(tocUrl);
      case "anystories":
        return tocAnystories(tocUrl);
      case "fictionmania":
        return tocFictionmania(tocUrl);
      case "masseffect2":
        return tocMasseffect2(tocUrl);
      case "trekfanfiction":
        return tocTrekfanfiction(tocUrl);
      case "utopiastories":
        return tocUtopiastories(tocUrl);
      case "asexstories":
        return tocAsexstories(tocUrl);
      case "matchanovels":
        return tocMatchaNovels(tocUrl);
      // New sites
      case "wuxiaworld":
        return tocWuxiaWorld(tocUrl);
      case "inkitt":
        return tocInkitt(tocUrl);
      case "readlightnovel":
        return tocReadLightNovel(tocUrl);
      case "literotica":
        return tocLiterotica(tocUrl);
      case "69shuba":
        return toc69shuba(tocUrl);
      case "novelight":
        return tocNovelight(tocUrl);
      case "honeyfeed":
        return tocHoneyfeed(tocUrl);
      case "mtlnovel":
        return tocMtlnovel(tocUrl);
      case "mtlnovelcom":
        return tocMtlNovel(tocUrl);
      case "wntl":
        return tocWntl(tocUrl);
      case "novelnow":
        return tocNovelnow(tocUrl);
      case "xiaxuenovels":
        return tocXiaxueNovels(tocUrl);

      default:
        return [];
    }
  };

  if (key !== "generic") {
    try {
      const items = await dedicated();
      if (items?.length) { recordToc("custom", items.length); return isJonaxx ? cleanJonaxxToc(items) : items; }
    } catch (e) {
      // A proven bot wall applies to every fallback too — don't re-churn.
      if (e?.blocked) throw e;
      console.warn("[fetcher] dedicated TOC parser failed", key, e?.message || e);
    }
  }

  // Unknown site, or the dedicated parser came back empty: staged generic
  // path (selectors, heuristic, AI, Madara probe) inside tocFromConfig.
  const config = lookupSiteConfig(new URL(tocUrl).hostname);
  // Sites with NO defined parser (no dedicated parser, no site config):
  // the main URL itself is chapter 1, and the default parser's chapters
  // follow it. The empty title becomes "Chapter 1" downstream (job and
  // frontend both fall back to Chapter N on empty titles). The guard
  // keeps the single-page fallback (which already IS the main URL) and
  // any list that already contains the main URL from duplicating it.
  const normMainUrl = (u) => String(u || "").split("#")[0].replace(/\/$/, "");
  const withMainFirst = (list) => {
    if (key !== "generic" || config || !list?.length) return list;
    if (list.some((i) => normMainUrl(i.url) === normMainUrl(tocUrl))) return list;
    return [{ url: tocUrl, title: "" }, ...list];
  };
  const tocOut = {};
  const items = await tocFromConfig(tocUrl, config, linkSelector, tocOut).catch((e) => {
    if (e?.blocked) throw e;
    return [];
  });
  if (items.length) { recordToc(tocOut.layer || "generic", items.length); return withMainFirst(isJonaxx ? cleanJonaxxToc(items) : items); }
  // Last resort: the deterministic heuristic on a fresh fetch. If even that
  // finds no chapter-like cluster, return an honest empty result instead of
  // the old raw sweep, which returned the page's navigation as a "TOC".
  // A fetch failure here still propagates, as it did before: the caller
  // should see the real error (404, blocked), not a silent empty list.
  const doc = parseHtml(await getText(tocUrl));
  const swept = heuristicTocLinks(doc, tocUrl);
  if (swept.length) { recordToc("heuristic", swept.length); return withMainFirst(isJonaxx ? cleanJonaxxToc(swept) : swept); }
  // Single-page fallback (generic hosts only): a page with no chapter list
  // but substantial readable text - an article, a one-shot story - converts
  // as a one-chapter book instead of failing or inventing a list from the
  // page's utility links.
  if (key === "generic") {
    const textLen = (doc.body?.textContent || "").replace(/\s+/g, " ").trim().length;
    if (textLen >= 800) {
      const title =
        textOf(doc.querySelector("h1")) ||
        (doc.title || "").split(/[|\u2013\u2014]/)[0].trim() ||
        "Untitled";
      recordToc("single-page", 1);
      return withMainFirst([{ url: tocUrl, title }]);
    }
  }
  recordToc("none", 0);
  return swept;
}

// Whole-page download, used for the main URL chapter on undefined-parser
// hosts: no content selector is applied at all, so the chapter is the
// page itself (scripts/styles stripped, everything else kept - including
// the page's own nav/footer text, because "whole" means whole).
export async function fetchWholePage(url) {
  const html = await smartGetText(url, 20000, 75000);
  const doc = parseHtml(html);
  doc.querySelectorAll("script, style, noscript, template, svg, iframe").forEach((n) => n.remove());
  if (!doc.body) throw new Error("No readable content on page");
  return doc.body.innerHTML;
}

// Extract chapter HTML from a page fetched through the Firecrawl session
// route, reusing the same selectors the normal parsers use.
function extractChapterFromHtml(rawHtml, url, key, selector) {
  const doc = parseHtml(rawHtml);
  if (key === "shanghaifantasy") {
    doc.querySelectorAll(".patreon1, nav, button, template, #comments, footer, .hideme, .ai-viewports, .code-block, script, ins").forEach((e) => e.remove());
    return extractWithSelector(doc, "div.contenta, body > div.flex, article");
  }
  let config = null;
  try { config = lookupSiteConfig(new URL(url).hostname); } catch { /* ignore */ }
  const candidates = [
    ...(selector ? [selector] : []),
    ...(config?.content || []),
    "#storytext", ".storytext",
    "#chapter-content", ".chapter-content", "#chr-content", "#mw-content-text",
    "main", "#content", "div.entry-content", "div.post-content",
    "div.reading-content", "article", ".content",
  ];
  const good = (html) => html && html.replace(/<[^>]+>/g, "").trim().length >= 200;
  let weak = "";
  for (const sel of candidates) {
    const html = extractWithSelector(doc, sel);
    if (good(html)) return html;
    if (!weak && html && html.replace(/<[^>]+>/g, "").trim().length >= 20) weak = html;
  }
  const dense = bodyByDensity(doc);
  return good(dense) ? dense : (weak || dense || "");
}

async function firecrawlChapter(chapterUrl, key, selector) {
  const html = await firecrawlFetchHtml(chapterUrl);
  const out = extractChapterFromHtml(html, chapterUrl, key, selector);
  if (!out || out.replace(/<[^>]+>/g, "").trim().length < 20) {
    const e = new Error("Firecrawl session returned no readable chapter text");
    e.blocked = true;
    throw e;
  }
  return out;
}

export async function fetchChapterContent(chapterUrl, contentSelector = "") {
  assertNotPremium(chapterUrl);
  let hostname = "";
  try {
    hostname = new URL(chapterUrl).hostname;
  } catch {
    /* ignore */
  }
  const key = siteKey(hostname);
  let attemptOut = {};
  let usedGeneric = false;
  const attempt = () => {
    attemptOut = {};
    usedGeneric = false;
    switch (key) {
      case "freewebnovel":
        return bodyFreeWebNovel(chapterUrl);
      case "novelfire":
        return bodyNovelFire(chapterUrl);
      case "jadescrolls":
        return bodyJadeScrolls(chapterUrl);
      case "snowytranslations":
        return bodySnowyTranslations(chapterUrl);
      case "novgo":
        return bodyNovGo(chapterUrl);
      case "novelbuddy":
        return bodyNovelBuddy(chapterUrl);
      case "lncrawl":
        return bodyLncrawl(chapterUrl);
      case "noveli":
        return bodyNoveli(chapterUrl);
      case "lightnovelto":
        return bodyLightNovelTo(chapterUrl);
      case "readallnovel":
        return bodyReadAllNovel(chapterUrl);
      case "novelroll":
        return bodyNovelRoll(chapterUrl);
      case "novelping":
        return bodyNovelPing(chapterUrl);
      case "readnoveleu":
        return bodyReadNovelEu(chapterUrl);
      case "googlesites":
        return bodyGoogleSites(chapterUrl);
      case "wuxiadreams":
        return bodyWuxiadreams(chapterUrl);
      case "mubooks":
        return bodyMubooks(chapterUrl);
      case "readnovel":
        return bodyReadNovel(chapterUrl);
      case "realmread":
        return bodyRealmRead(chapterUrl);
      case "novelarchive":
        return bodyNovelArchive(chapterUrl);
      case "crescentmoon":
        return bodyGeneric(chapterUrl, ".entry-content");
      case "novelarrow":
        return bodyNovelArrow(chapterUrl);
      case "wattpad":
        return bodyWattpad(chapterUrl);
      case "hako":
        return bodyHako(chapterUrl);
      case "tianya":
        return bodyTianya(chapterUrl);
      case "zenithtls":
        return bodyGeneric(chapterUrl, '.chapter__content, article, .entry-content');
      case "readnovelmtl":
        return bodyReadNovelMtl(chapterUrl);
      case "shanghaifantasy":
        return bodyShanghaiFantasy(chapterUrl);
      case "novelnice":
        return bodyNovelNice(chapterUrl);
      case "novelfreely":
        return bodyNovelFreely(chapterUrl);
      case "novelcool":
        return bodyNovelCool(chapterUrl);
      case "alicesw":
        return bodyAlicesw(chapterUrl);
      case "novelphoenix":
        return bodyGeneric(chapterUrl, "#content");
      case "truyenfull":
        return bodyGeneric(chapterUrl, "#chapter-c");
      case "skynovels":
        return bodySkynovels(chapterUrl);
      case "chireads":
        return bodyGeneric(chapterUrl, "div#content");
      case "novelfrance":
        return bodyGeneric(chapterUrl, ".chapter-content");
      case "xperimentalhamid":
        return bodyGeneric(chapterUrl, "article");
      // Fanfic sites (wpd.my build, 6 Dec 2026)
      case "efiction":
        return bodyEfiction(chapterUrl);
      case "xenforo":
        return bodyXenForo(chapterUrl);
      case "mediaminer":
        return bodyMediaminer(chapterUrl);
      case "fanficauthors":
        return bodyFanficAuthors(chapterUrl);
      case "lcfanfic":
        return bodyLcfanfic(chapterUrl);
      case "phoenixsong":
        return bodyPhoenixsong(chapterUrl);
      case "readonlymind":
        return bodyReadonlymind(chapterUrl);
      case "moboreader":
        return bodyMoboreader(chapterUrl);
      case "trekfanfiction":
        return bodyTrekfanfiction(chapterUrl);
      case "utopiastories":
        return bodyUtopiastories(chapterUrl);
      case "anystories":
        return bodyAnystories(chapterUrl);
      case "matchanovels":
        return bodyGeneric(chapterUrl, ".mn-lector");
      // New sites
      case "wuxiaworld":
        return bodyWuxiaWorld(chapterUrl);
      case "inkitt":
        return bodyInkitt(chapterUrl);
      case "readlightnovel":
        return bodyReadLightNovel(chapterUrl);
      case "literotica":
        return bodyLiterotica(chapterUrl);
      case "69shuba":
        return body69shuba(chapterUrl);
      case "ixdzs8":
        return bodyIxdzs8(chapterUrl);
      case "novelhi":
        return bodyNovelHi(chapterUrl);
      case "foxteller":
        return bodyFoxteller(chapterUrl);
      case "piaotia":
        return bodyPiaotia(chapterUrl);
      case "quanben":
        return bodyQuanben(chapterUrl);
      case "konkon":
        return bodyKonkon(chapterUrl);
      case "snoutandco":
        return bodySnoutAndCo(chapterUrl);
      case "novel543":
        return bodyNovel543(chapterUrl);
      case "readingpia":
        return bodyReadingpia(chapterUrl);
      case "neobook":
        return bodyNeobook(chapterUrl);
      case "novelight":
        return bodyNovelight(chapterUrl);
      case "wntl":
        return bodyWntl(chapterUrl);
      case "novelnow":
        return bodyNovelnow(chapterUrl);

      default:
        usedGeneric = true;
        if (MAJOR_BODY_SELECTORS[key]) {
          return bodyGeneric(chapterUrl, contentSelector || MAJOR_BODY_SELECTORS[key], attemptOut);
        }
        return bodyGeneric(chapterUrl, contentSelector, attemptOut);
    }
  };

  const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);
  // JS-shell loading placeholders (AliceSW 22 Dec: "正在加载章节")
  // are not chapter text, however long the title makes them.
  const isLoadingShell = (h) => /正在加载章节|loading chapter/i.test(h || "") && textLen(h) < 300;
  const enough = (h) => textLen(h) >= 20 && !isLoadingShell(h);
  // Some parsers already retry internally against metered APIs — don't stack
  // up to 5 reader calls per attempt) — restarting those from this outer loop
  // multiplies straight into the site's rate limit, so they get one attempt.
  // The generic path already sweeps every route inside one attempt, so a
  // single retry is plenty there too.
  // Firecrawl hosts: one direct attempt, then the session/scrape route.
  // Three ladder sweeps per chapter made webnovel jobs crawl at
  // ~1 chapter/30 s (22 Dec 2026 verification job).
  const maxAttempts = firecrawlHost(hostname) ? 1 : key === "generic" ? 2 : 3;
  let last = "";
  let lastLayer = null;
  const attemptLayer = () => (usedGeneric ? attemptOut.layer || "generic" : "custom-body");
  let thinTries = 0;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const html = await attempt();
      if (enough(html)) { recordContent(attemptLayer()); return cleanChapterContent(html); }
      if (textLen(html) > 0) {
        // The parser DID return content — the chapter is genuinely short (an
        // author's note, a prologue card). Re-downloading cannot change that:
        // allow one second chance in case the first hit was a partial page,
        // then accept the longest version instead of burning more requests.
        if (textLen(html) > textLen(last)) { last = html; lastLayer = attemptLayer(); }
        if (++thinTries >= 2) break;
      }
    } catch (e) {
      if (e?.blocked) {
        // Bot wall on every datacenter route: the Firecrawl session route
        // (mobile-carrier egress) is the proven way through for its hosts.
        if (firecrawlHost(hostname)) { recordFetch("firecrawl"); recordContent("firecrawl"); return firecrawlChapter(chapterUrl, key, contentSelector); }
        recordContent("failed");
        throw e;
      }
      if (e?.lockedChapter) { recordContent("failed"); throw e; } // paywalled chapter — retrying cannot
      // help, and the generic fallback below would ship the lock teaser.
      if (e?.status === 404) { recordContent("failed"); throw e; } // chapter/book gone (2026-12-20:
      // NovelNice deleted a book mid-job; swallowing the 404 here turned
      // it into "empty content", which the job runner read as a bot wall)
      /* retry */
    }
    if (i < maxAttempts - 1) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
  }
  // Only when the parser produced nothing at all (site changed its markup) —
  // retry through the generic path, which includes the AI selector fallback.
  if (!last && key !== "generic") {
    try {
      const genericOut = {};
      const html = await bodyGeneric(chapterUrl, contentSelector, genericOut);
      if (enough(html)) { recordContent(genericOut.layer || "generic"); return cleanChapterContent(html); }
      if (!last && html) lastLayer = genericOut.layer || "generic";
      last = last || html;
    } catch {
      /* ignore */
    }
  }
  // Thin junk from a wall page must not ship when the Firecrawl route
  // can get the real chapter (webnovel wall pages extract ~100 chars).
  if (firecrawlHost(hostname) && textLen(last) < 200) {
    try {
      const fc = await firecrawlChapter(chapterUrl, key, contentSelector);
      if (textLen(fc) > textLen(last)) { recordFetch("firecrawl"); recordContent("firecrawl"); return fc; }
    } catch { /* fall through to whatever we have */ }
  }
  if (last) { recordContent(lastLayer || "weak"); return cleanChapterContent(last); }
  // Nothing readable through the normal routes: for Firecrawl hosts the
  // empty page is usually the wall itself, so try the session route once.
  if (firecrawlHost(hostname)) { recordFetch("firecrawl"); recordContent("firecrawl"); return firecrawlChapter(chapterUrl, key, contentSelector); }
  recordContent("failed");
  throw new Error("Chapter content appears to be empty");

}

/**
 * Strip the website name and SEO tags that novel sites append to a book
 * title (in <title> / og:title): "Read <Title> Novel Online For Free",
 * "<Title> Online — ReadAllNovel", "<Title> | NovelPing", and the like.
 * Only strips segments that look like site/tag junk — a real subtitle
 * (e.g. "Re:Zero - Starting Life in Another World") is kept, and a title
 * that merely contains "Online" or "Library" (e.g. "Online Game: …",
 * "Library of Heaven's Path") is untouched. Used by fetchBookMeta so the
 * EPUB title and the Library name are clean, and by the library title
 * derivation so already-stored polluted names display cleanly.
 */
export function cleanBookTitle(raw) {
  let t = String(raw || "").replace(/\s+/g, " ").trim();
  if (!t) return t;
  const SITE_WORDS = /novel|read|online|librar|webnovel|wuxia|fanfic|manga|manhwa|manhua|book|fiction|free|stories|chapter/i;
  const BRANDS = new Set([
    "novelping", "readallnovel", "novelfull", "novelbuddy", "novelroll",
    "readnovelfree", "wuxiaworld", "royalroad", "scribblehub",
    "novelbin", "novelhall", "lightnovel", "webnovel", "readlightnovel",
    "novelupdates", "novelgo", "novelfire", "novelcool", "fanfiction",
    "wattpad", "archiveofourown", "ao3", "novelonline", "readnovel", "freenovel",
    "lightnovelpub",
  ]);
  // A brand token: the word equals a known brand, or starts with one
  // (catches suffixed forms like "wuxiaworldeu", "lightnovel.to",
  // "readnoveleu", "novelcool.com", "ao3saver.com").
  const isBrandToken = (w) => {
    const c = String(w || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!c) return false;
    if (BRANDS.has(c)) return true;
    for (const b of BRANDS) if (c.length > b.length && c.startsWith(b)) return true;
    return false;
  };
  const isBrandWord = (w) => /^[A-Z][a-z]+[A-Z]/.test(w) || /^[a-z]+[A-Z]/.test(w);
  // URL-like leading token (for titles that are really a URL).
  const isUrlToken = (w) => {
    const lw = String(w || "").toLowerCase();
    return /^(https?|www|m|web|book|works?|story|com|org|net)$/.test(lw) || lw.includes(".");
  };
  for (let i = 0; i < 5; i++) {
    const before = t;
    // A title that is really a URL ("https m.webnovel.com book shadow-slave
    // <id>"): drop the leading URL tokens, keep the book slug words.
    if (/^https?\b/i.test(t)) {
      const words = t.split(/\s+/);
      let j = 0;
      while (j < words.length && isUrlToken(words[j])) j++;
      if (j > 0 && j < words.length) t = words.slice(j).join(" ");
    }
    // Leading site-brand word (e.g. "Readallnovel A Court Of Lost Stars").
    {
      const words = t.split(/\s+/);
      if (words.length > 1 && isBrandToken(words[0])) t = words.slice(1).join(" ");
    }
    // Leading "404" (an error-page title) and leading "Read " SEO prefix.
    t = t.replace(/^404\s+/i, "");
    t = t.replace(/^read\s+/i, "");
    // Trailing "table of contents" (a TOC page title used as the book title).
    t = t.replace(/\s+table\s+of\s+contents\s*$/i, "");
    // Trailing "read <word> novels at <brand>" — the WuxiaWorldEU /
    // ReadNovelEU title format ("... Read Wuxia Novels At Wuxiaworldeu").
    t = t.replace(/\s+read\s+\w+\s+novels?\s+at\s+\S+\s*$/i, "");
    // Trailing tag phrases at the very end.
    t = t.replace(/\s+novel\s+online(\s+for)?(\s+free)?\s*$/i, "");
    t = t.replace(/\s+online\s+(for\s+)?free\s*$/i, "");
    t = t.replace(/\s+read\s+online\s*$/i, "");
    t = t.replace(/\s+online\s+read\s*$/i, "");
    t = t.replace(/\s+free\s+online\s*$/i, "");
    t = t.replace(/\s+online\s*$/i, "");
    // Trailing URL fragment starting at https/http (mid-title URL junk).
    t = t.replace(/\s+https?\b.*$/i, "");
    // Trailing chapter-range tag from batch files ("... C1 574").
    t = t.replace(/\s+c\d+\s+\d+(\s+\d+)?\s*$/i, "");
    // Trailing "<brand> <long-number>" (a category tag + story id).
    {
      const words = t.split(/\s+/);
      const n = words.length;
      if (n > 2 && /^\d{5,}$/.test(words[n - 1]) && isBrandToken(words[n - 2])) {
        t = words.slice(0, -2).join(" ");
      }
    }
    // Trailing long numeric id on its own (a URL/story id artifact).
    t = t.replace(/\s+\d{5,}\s*$/, "");
    // Trailing "<brand> official" / "<brand> archive" (site attribution).
    {
      const words = t.split(/\s+/);
      const n = words.length;
      if (n > 2 && ["official", "archive"].includes(words[n - 1].toLowerCase()) && isBrandToken(words[n - 2])) {
        t = words.slice(0, -2).join(" ");
      }
    }
    // Leading long numeric id on its own (a work/story id artifact).
    {
      const words = t.split(/\s+/);
      if (words.length > 1 && /^\d{5,}$/.test(words[0])) t = words.slice(1).join(" ");
    }
    // Trailing site-name segment after |, em/en dash, or hyphen — only when
    // the tail looks like a site/brand (short + site keyword, or a single
    // CamelCase brand word). A longer descriptive subtitle is kept.
    const m = t.match(/^(.*)[\s]*[|—–\-]\s*([^|—–\-]{1,40})$/);
    if (m) {
      const head = m[1].trim();
      const tail = m[2].trim();
      const tailWords = tail.split(/\s+/).length;
      if (head && tail && tailWords <= 4 && (SITE_WORDS.test(tail) || (tailWords === 1 && isBrandWord(tail)))) {
        t = head;
      }
    }
    // Trailing site-brand word (no separator left — e.g. a filename-derived
    // title), suffix-tolerant.
    {
      const words = t.split(/\s+/);
      if (words.length > 1 && isBrandToken(words[words.length - 1])) t = words.slice(0, -1).join(" ");
    }
    // Lone trailing status/tag words ("Novel", "Complete", "Read", "Free").
    // "Novel" is not stripped when it follows a/an/the — there it is part
    // of the title phrase ("... in a novel"), not a tag.
    {
      const words = t.split(/\s+/);
      const last = (words[words.length - 1] || "").toLowerCase();
      const prev = (words[words.length - 2] || "").toLowerCase();
      const isNovelAfterArticle = last === "novel" && ["a", "an", "the"].includes(prev);
      if (words.length > 1 && ["novel", "complete", "read", "free"].includes(last) && !isNovelAfterArticle) {
        t = words.slice(0, -1).join(" ");
      }
    }
    t = t.replace(/\s+/g, " ").trim();
    if (!t) { t = before; break; }
    if (t === before) break;
  }
  return t;
}

/** Fetch metadata (title / author / cover) from a TOC page, best-effort. */
export async function fetchBookMeta(tocUrl) {
  assertNotPremium(tocUrl);
  // Ridibooks series pages render the book header (title / author / cover)
  // into __NEXT_DATA__; read the meta from there.
  try {
    if (new URL(tocUrl).hostname.includes("ridibooks.com")) {
      const { header, html } = await ridiSeriesPage(ridiSeriesId(tocUrl));
      const info = (header && header.information) || {};
      const title = (info.title && info.title.title) || "";
      const authors = [];
      for (const g of info.authorGroups || [])
        for (const a of g.authors || []) if (a.name) authors.push(a.name);
      const cover =
        (header &&
          header.thumbnail &&
          header.thumbnail.cover &&
          (header.thumbnail.cover.xxlarge || header.thumbnail.cover.large)) ||
        "";
      const ogDesc = (html.match(/property="og:description" content="([^"]*)"/) || [])[1] || "";
      if (title) {
        return {
          title,
          author: authors.join(", "),
          cover,
          description: ogDesc
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, "&")
            .trim(),
        };
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // ReadNovelEU pages carry the book meta in __NEXT_DATA__; take it
  // from there so the title is clean (no "Read Wuxia Novels" suffix).
  try {
    if (new URL(tocUrl).hostname.includes("readnovel.eu")) {
      const meta = await readnovelEuMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // RealmRead pages title themselves "<Title> by <Author> — Read Free |
  // RealmRead"; take the title from the part before " by ".
  try {
    if (new URL(tocUrl).hostname.includes("realmread.com")) {
      const meta = await realmreadMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // NovelArchive pages title themselves "<Title> | Novel Archive".
  try {
    if (new URL(tocUrl).hostname.includes("novelarchive.st")) {
      const meta = await novelarchiveMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // Google Sites pages title themselves "<site-name> - <novel-title>"
  // (e.g. "loveeattea - An Unbreakable Marriage"), and the site name is not
  // a known brand, so the generic cleaner would leave it in. Take the
  // title from the part after the last " - ".
  try {
    if (new URL(tocUrl).hostname.includes("sites.google.com")) {
      const meta = await googleSitesMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // WuxiaDreams pages title themselves "<Title> (novel)".
  try {
    if (new URL(tocUrl).hostname.includes("wuxiadreams.com")) {
      const meta = await wuxiadreamsMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // MuBooks pages title themselves "<Title> - Free Ongoing Web Novel |
  // MuBooks" (og:title "<Title> — MuBooks").
  try {
    if (new URL(tocUrl).hostname.includes("mubooks.com")) {
      const meta = await mubooksMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // Read-Novel pages title themselves "<Title> - Read Novel" and carry
  // no og: tags.
  try {
    if (new URL(tocUrl).hostname.includes("read-novel.com")) {
      const meta = await readnovelMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // JadeScrolls pages are client-side shells with no book meta in the HTML;
  // take the meta from the same API the TOC parser uses.
  try {
    if (new URL(tocUrl).hostname.includes("jadescrolls.com")) {
      const slug = new URL(tocUrl).pathname.split("/").filter(Boolean)[1];
      if (slug) {
        const novel = await jadescrollsNovel(slug);
        return {
          title: novel.title || "",
          author: novel.author_name || "",
          cover: novel.cover_image || "",
          description: String(novel.synopsis || "")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim(),
        };
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // NovelBuddy pages are client-side shells with no book meta in the HTML;
  // take the meta from the same API the TOC parser uses.
  try {
    const host = new URL(tocUrl).hostname;
    if (host.includes("novelbuddy.") || host.includes("webnovelonline.com")) {
      const id = await novelBuddyTitleId(tocUrl);
      const titleJson = await getJson(`https://api.novelbuddy.me/titles/${id}`);
      const t = titleJson?.data?.title || {};
      const authors = [...new Set((t.authors || []).map((a) => a.name).filter(Boolean))];
      if (t.name) {
        return {
          title: t.name,
          author: authors.join(", "),
          cover: t.cover || "",
          description: String(t.summary || "")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim(),
        };
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // Lncrawl pages are client-side shells with no book meta in the HTML;
  // take the meta from the same API the TOC parser uses.
  try {
    const host = new URL(tocUrl).hostname;
    if (host.includes("lncrawl.bitanon.dev")) {
      const novelId = lncrawlNovelId(tocUrl);
      if (novelId) {
        const meta = await lncrawlNovelMeta(novelId);
        if (meta.title) return meta;
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // Noveli.to pages are client-side shells with no book meta in the HTML;
  // take the meta from the same API the TOC parser uses.
  try {
    const host = new URL(tocUrl).hostname;
    if (host.includes("noveli.to")) {
      const novelSlug = noveliNovelSlug(tocUrl);
      if (novelSlug) {
        const meta = await noveliNovelMeta(novelSlug);
        if (meta.title) return meta;
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // WNTL series pages are client-side shells with no book meta in the HTML;
  // take the meta from the same novels API the TOC parser uses.
  try {
    const host = new URL(tocUrl).hostname;
    if (host.includes("wntl.net")) {
      const id = new URL(tocUrl).pathname.split("/").filter(Boolean)[1];
      const data = await getJson("https://wntl.net/api/novels");
      const novel = (data?.novels || []).find((n) => n.id === id);
      if (novel?.title) {
        return {
          title: novel.title,
          author: novel.author || "",
          cover: novel.cover ? `https://wntl.net${novel.cover}` : "",
          description: String(novel.description || "").replace(/\s+/g, " ").trim(),
        };
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // NovelNow story pages are client-side shells with no book meta in the HTML;
  // take the meta from the detail API the TOC parser uses.
  try {
    const host = new URL(tocUrl).hostname;
    if (host.includes("novelnow.com")) {
      const story = new URL(tocUrl).pathname.split("/").filter(Boolean)[1] || "";
      const id = story.split("_").pop();
      const d = await getJson(
        `https://api.lyramob.com/v1/detail/${encodeURIComponent(id)}?risk=5&country=us&product=novelfun`
      );
      const info = d?.data || {};
      if (info?.name) {
        const cover = info.cover
          ? `https://s.lyramob.com/images/${String(info.cover).replace(/\.(jpg|gif)$/i, ".webp")}`
          : "";
        return {
          title: info.name,
          author: info.author || "",
          cover,
          description: String(info.description || "").replace(/\s+/g, " ").trim(),
        };
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  try {
    const doc = parseHtml(await getText(tocUrl));
    const pick = (sels) => {
      for (const s of sels) {
        const el = doc.querySelector(s);
        const v = (el?.getAttribute?.("content") || el?.textContent || "").trim();
        if (v) return v;
      }
      return "";
    };
    const pickSrc = (sels) => {
      for (const s of sels) {
        const el = doc.querySelector(s);
        const v = (
          el?.getAttribute?.("content") ||
          el?.getAttribute?.("src") ||
          el?.getAttribute?.("data-src") ||
          ""
        ).trim();
        if (v) {
          try {
            return new URL(v, tocUrl).href;
          } catch {
            return v;
          }
        }
      }
      return "";
    };
    const meta = {
      // NovelFull-family pages have no og:title and their first <h1> is the
      // genre link (e.g. "Action"), while the real title is <h3 class="title">.
      // Clean the picked title: og:title / <title> on many sites carries the
      // site name and SEO tags ("Read <Title> Novel Online For Free",
      // "<Title> | NovelPing") — strip those so the EPUB title and the
      // Library name are the book's name only (cleanBookTitle).
      title: cleanBookTitle(pick(['meta[property="og:title"]', 'meta[name="twitter:title"]', ".desc h3.title", "h3.title", "h1", "title"])),
      author: pick(['meta[property="og:novel:author"]', '[itemprop="author"]', ".author a", 'a[href*="/author/"]', 'a[href*="author"]', ".author"]),
      cover: pickSrc(['meta[property="og:image"]', ".book img", ".book-img img", ".novel-cover img", "img.cover"]),
      description: pick(['meta[property="og:description"]', 'meta[name="description"]']),
    };
    // A site that has shut down serves the same announcement on every page
    // (its meta description says so) — lightnovelpub.com: "The Light Novel
    // World platform has been suspended and permanently shut down." Fail
    // honestly instead of returning the announcement as the book's title
    // and producing a 1-chapter EPUB of the shutdown notice.
    const SHUTDOWN_RE = /permanently shut down|has been suspended|suspended and permanently|platform (has been|is) (shut down|suspended|closed down)/i;
    if (SHUTDOWN_RE.test(meta.description || "") || SHUTDOWN_RE.test(meta.title || "")) {
      let host = "";
      try { host = new URL(tocUrl).hostname.replace(/^www\./, ""); } catch { /* ignore */ }
      throw new Error(
        `${host || "This site"} has shut down — it no longer hosts novels, so there is nothing to download.`
      );
    }
    return meta;
  } catch (e) {
    // A shutdown error is a real answer, not a fetch failure — let it
    // through so the caller shows it instead of an empty title.
    if (e && /has shut down — it no longer hosts novels/.test(e.message)) throw e;
    return { title: "", author: "", cover: "", description: "" };
  }
}

/** Bounded-concurrency map that preserves input order. */
// TOC pagination must not silently truncate: a failed page retried
// once, then the whole TOC fails honestly instead of shipping a
// partial book (audit round 4, 22 Dec 2026).
async function fetchPagesComplete(items, concurrency, fn, label = "chapter list") {
  const attempt = async (list) => mapPool(list, concurrency, async (it) => {
    try { return await fn(it); } catch { return ""; }
  });
  let htmls = await attempt(items);
  const failedIdx = htmls.map((h, i) => (h ? -1 : i)).filter((i) => i >= 0);
  if (failedIdx.length) {
    await new Promise((r) => setTimeout(r, 2000));
    const retried = await attempt(failedIdx.map((i) => items[i]));
    retried.forEach((h, k) => { if (h) htmls[failedIdx[k]] = h; });
    const still = htmls.filter((h) => !h).length;
    if (still) {
      throw new Error(`Incomplete ${label}: ${still} of ${items.length} pages could not be loaded — please try again`);
    }
  }
  return htmls;
}

async function retryTocPage(fn, collected, label = "chapter list") {
  try {
    return await fn();
  } catch (e) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      return await fn();
    } catch {
      if (collected > 0) {
        throw new Error(`Incomplete ${label}: a page could not be loaded after retry — please try again`);
      }
      return null;
    }
  }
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
