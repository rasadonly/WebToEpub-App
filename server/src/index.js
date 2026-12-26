// Link to EPUB — server-side conversion API.
// Jobs run on the dyno and keep going after the browser tab closes.
import express from "express";
import cors from "cors";
import compression from "compression";
import fs from "node:fs";
import dns from "node:dns/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  fetchChapterLinks,
  fetchChapterContent,
  fetchWholePage,
  fetchBookMeta,
  cleanBookTitle,
  mapPool,
  supportedDomains,
  lookupSiteConfig,
  stealthGet,
  smartGetText,
  peerFetchHtmlLocal,
  httpPostText,
  peerPostHtml,
  warmJar,
  jarCookieHeader,
  jarStore,
  decodeBodyText,
  siteKey,
  detectChapterSelectors,
  searchLncrawl,
  searchNoveli,
  searchNovelRoll,
  searchNovelPing,
  searchReadNovelEu,
  searchReadNovel,
  searchNoBadNovel,
  searchMvlempyr,
  searchAlphapolis,
  searchAsianovel,
  searchDasuitl,
  searchNovelbuddy,
  searchNovelphoenix,
  searchTruyenfull,
  searchChireads,
  searchNovelFrance,
  searchXperimentalhamid,
  searchPsychfic,
  searchSiye,
  searchMidnightwhispers,
  searchMtt,
  searchNarutofic,
  searchWalkingtheplank,
  searchWhofic,
  searchGluttonyfiction,
  searchMediaminer,
  searchAlthistory,
  searchPmdfanfiction,
  searchTouchfluffytail,
  searchTrekfanfiction,
  searchFictionalley,
  searchStoriesofarda,
  searchReadonlymind,
  searchAdultfanfiction,
  searchMasseffect2,
  lncrawlAuthHeader,
} from "./fetcher.js";
import { newJobTelemetry, withJobTelemetry, finishJobTelemetry, telemetryTotals, recordToc } from "./telemetry.js";
import { buildEpub, sanitizeFilename, writeChapterFile, countEpubChapters, epubTitle } from "./epub.js";
import { createWorkPool, DEFAULT_MAX_ACTIVE_JOBS } from "./workPool.js";
import { uploadToLibrary, uploadToLibraryWithJobState, libraryEnabled, deleteFromLibrary, downloadFromLibrary, saveJobState, deleteJobState, listJobStates } from "./library.js";
import { sendEpub } from "./download.js";
import { getLibraryIndex, startLibraryIndex, refreshLibraryIndex } from "./libraryIndex.js";

const app = express();
app.set("trust proxy", 1);
app.use(cors({ origin: true, exposedHeaders: ["Content-Disposition"] }));
app.use(compression());
app.use(express.json({ limit: "10mb" }));

// Handle invalid JSON payload errors gracefully (e.g. probes/bots sending non-JSON body)
app.use((err, _req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({ error: "Invalid JSON payload" });
  }
  next(err);
});

const PORT = process.env.PORT || 3000;
const CONCURRENCY = Number(process.env.FETCH_CONCURRENCY || 16);
const chapterPool = createWorkPool(Number(process.env.GLOBAL_FETCH_CONCURRENCY || 40));
const packingPool = createWorkPool(1);
const uploadPool = createWorkPool(1);
const JOB_TTL_MS = Number(process.env.JOB_TTL_MS || 6 * 60 * 60 * 1000); // 6h
// Raw translation jobs stay downloadable for 24h, not 6h: a book the
// community library refuses (under 100 KB) must still be
// downloadable from linktoepub for a full day after it finishes.
const RAW_JOB_TTL_MS = Number(process.env.RAW_JOB_TTL_MS || 24 * 60 * 60 * 1000); // 24h
const OUT_DIR = path.join(os.tmpdir(), "link-to-epub");
fs.mkdirSync(OUT_DIR, { recursive: true });

/** jobId -> job */
const jobs = new Map();
/** jobId -> the original request, so a restarted server can resume the work. */
const jobSpecs = new Map();

// Jobs survive dyno/Space restarts: state + request are mirrored to disk and
// anything that was still running is picked up again on boot.
const STATE_DIR = process.env.JOB_STATE_DIR || path.join(OUT_DIR, "state");
fs.mkdirSync(STATE_DIR, { recursive: true });

const lastPersist = new Map();

/** Write only the local state file (no HF save). Used at completion when
 * the combined EPUB + job-state commit already saved the state to HF. */
function writeLocalJobState(job) {
  lastPersist.set(job.id, Date.now());
  const spec = jobSpecs.get(job.id) || null;
  const target = path.join(STATE_DIR, `${job.id}.json`);
  const tmp = `${target}.tmp`;
  fs.promises
    .writeFile(tmp, JSON.stringify({ job, spec }))
    .then(() => fs.promises.rename(tmp, target))
    .catch(() => {});
}

function persistJob(job, force = false) {
  const now = Date.now();
  if (!force && now - (lastPersist.get(job.id) || 0) < 3000) return;
  writeLocalJobState(job);
  // Durable copy (2026-11-19): the local STATE_DIR lives under os.tmpdir(),
  // which Heroku wipes on every deploy/restart — so a running job's state
  // vanished and restoreJobs() had nothing to resume. Also keep the state
  // in the HF dataset, where it survives a restart. Only on forced persists
  // (creation / error / completion) so a running job does not spam the HF
  // API. Fire-and-forget: a failed remote save must never break a job.
  if (force && libraryEnabled()) {
    saveJobState(job, jobSpecs.get(job.id) || null).catch(() => {});
  }
}

function forgetJob(id) {
  const job = jobs.get(id);
  if (job?.file) fs.promises.unlink(job.file).catch(() => {});
  fs.promises.unlink(path.join(OUT_DIR, `${id}.epub`)).catch(() => {});
  jobs.delete(id);
  jobSpecs.delete(id);
  lastPersist.delete(id);
  fs.promises.unlink(path.join(STATE_DIR, `${id}.json`)).catch(() => {});
  // Drop the durable copy too (fire-and-forget).
  if (libraryEnabled()) deleteJobState(id).catch(() => {});
}

function publicJob(job) {
  const { file, chapters, ...rest } = job;
  return { ...rest, ready: job.status === "done" };
}

function cleanup() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    const ttl = job.kind === "raw" ? RAW_JOB_TTL_MS : JOB_TTL_MS;
    if (now - job.updatedAt > ttl) {
      job.cancelled = true;
      job.stopped = true;
      forgetJob(id);
    }
  }
}
setInterval(cleanup, 10 * 60 * 1000).unref();

app.get("/health", (_req, res) => res.json({ ok: true, jobs: jobs.size, uptime: process.uptime(), runningJobs: activeJobs, queuedJobs: jobQueue.length, maxActiveJobs: MAX_ACTIVE_JOBS, chapterFetches: chapterPool.active }));

// ---- Live stats (active jobs + active users) -------------------------------
const visitors = new Map(); // visitorId -> lastSeen ms
const VISITOR_TTL_MS = 90 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [id, seen] of visitors) if (now - seen > VISITOR_TTL_MS) visitors.delete(id);
  for (const [ip, hits] of shareAttempts) {
    const fresh = hits.filter((t) => now - t < 3600_000);
    if (fresh.length) shareAttempts.set(ip, fresh); else shareAttempts.delete(ip);
  }
}, 5 * 60 * 1000).unref();

app.get("/api/library", async (req, res) => {
  try {
    const idx = await getLibraryIndex();
    if (!idx) return res.status(503).json({ error: "library list not ready" });
    res.set("Cache-Control", "public, max-age=60");
    res.json(idx);
  } catch (e) {
    res.status(503).json({ error: String(e?.message || e) });
  }
});


// Admin endpoints (restart, library delete, job list) require the
// ADMIN_SECRET env var via x-admin-secret header. Unset = disabled.
// Audit 22 Dec 2026: these were open to anyone with curl.
const ADMIN_SECRET = (process.env.ADMIN_SECRET || "").trim();
function isAdmin(req) {
  if (!ADMIN_SECRET) return false;
  const given = String(req.headers["x-admin-secret"] || "");
  if (given.length !== ADMIN_SECRET.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ ADMIN_SECRET.charCodeAt(i);
  return diff === 0;
}
// One credential for the owner (22 Dec): the Admin Panel password
// (verified by the Supabase admin-login function) also unlocks the
// backend admin endpoints, so there is no second secret to paste.
// Verified passwords are cached by hash for 10 minutes.
const adminPwCache = new Map();
async function isAdminAsync(req) {
  if (isAdmin(req)) return true;
  const given = String(req.headers["x-admin-secret"] || "");
  if (!given || given.length > 200) return false;
  const hash = crypto.createHash("sha256").update(given).digest("hex");
  const hit = adminPwCache.get(hash);
  if (hit && Date.now() - hit < 10 * 60 * 1000) return true;
  try {
    const r = await fetch("https://iwttxylxladzdfceswim.supabase.co/functions/v1/admin-login", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: "sb_publishable_-nC5Mu1rXo4SNHGoMu-NAw_-AokAtgW" },
      body: JSON.stringify({ password: given }),
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json().catch(() => null);
    if (r.ok && j?.ok) {
      if (adminPwCache.size > 100) adminPwCache.clear();
      adminPwCache.set(hash, Date.now());
      return true;
    }
  } catch { /* fall through */ }
  return false;
}
async function requireAdmin(req, res) {
  if (await isAdminAsync(req)) return true;
  res.status(401).json({ error: "admin secret required" });
  return false;
}

// SSRF guard: user-supplied URLs must be http(s) to public hosts.
// Blocks loopback/private/link-local IP literals and localhost names
// (cloud metadata 169.254.169.254, our own admin endpoints, peers'
// internal networks). DNS-rebinding via public names resolving private
// is not covered — literal/name checks close the direct vectors.
function isPrivateHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (h.includes(":")) { // IPv6 literal
    const x = h.replace(/^\[|\]$/g, "");
    return x === "::1" || x.startsWith("fe80") || x.startsWith("fc") || x.startsWith("fd") || x.startsWith("::ffff:127.") || x.startsWith("::ffff:10.") || x.startsWith("::ffff:192.168.");
  }
  return false;
}
function publicUrlError(url) {
  let u;
  try { u = new URL(String(url || "")); } catch { return "invalid URL"; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "only http(s) URLs are supported";
  if (isPrivateHost(u.hostname)) return "that address is not allowed";
  return null;
}
// DNS-rebinding guard: a public name resolving to a private address is
// still private. Cached 10 min; lookup failure does not block (the
// fetch itself will fail honestly).
const dnsCache = new Map();
async function publicUrlErrorAsync(url) {
  const sync = publicUrlError(url);
  if (sync) return sync;
  let host;
  try { host = new URL(String(url)).hostname.toLowerCase(); } catch { return "invalid URL"; }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) return null;
  const hit = dnsCache.get(host);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.err;
  let err = null;
  try {
    const records = await dns.lookup(host, { all: true });
    if (records.some((r) => isPrivateHost(r.address))) err = "that address is not allowed";
  } catch { /* unresolvable: let fetch report it */ }
  if (dnsCache.size > 5000) dnsCache.clear();
  dnsCache.set(host, { err, at: Date.now() });
  return err;
}

// Admin Panel: delete one EPUB from the shared library. The path must be a
// books/ EPUB so this endpoint cannot remove anything else from the dataset.
app.post("/api/library/delete", express.json(), async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  const path = String(req.body?.path || "");
  if (!/^books\/[^/]+\/[^/]+\.epub$/i.test(path)) {
    return res.status(400).json({ error: "path must be a books/<date>/<name>.epub file" });
  }
  try {
    await deleteFromLibrary(path);
    res.json({ ok: true, path });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

// Community share: a forum reader uploads an EPUB for a book request and the
// file is committed to the shared library so everyone can download it. The
// raw request body IS the EPUB; the book title and sharer name travel in
// headers. Public by design (the forum has no accounts), so validate the
// file properly and throttle per connection.
function isEpubBuffer(buf) {
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) return false; // "PK" zip magic
  const probe =
    buf.subarray(0, Math.min(buf.length, 64 * 1024)).toString("latin1") +
    buf.subarray(Math.max(0, buf.length - 128 * 1024)).toString("latin1");
  return probe.includes("application/epub+zip") && probe.includes("META-INF/container.xml");
}

/** Same title key the library UI dedupes by (bridge.ts).
 * Unicode-aware (2026-11-01, /raw fix): the old ASCII-only
 * [^a-z0-9] key collapsed every CJK title to "" so Japanese /
 * Korean / Chinese books could never match a stored copy —
 * duplicate detection and "already available" suggestions
 * silently never fired for them. */
const libraryTitleKey = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Title for a stored library file, mirroring prettyTitleFromPath in bridge.ts.
 * Cleaned of site names / SEO tags (cleanBookTitle) so a file saved from a
 * polluted page title ("… Novel Online Free", "… | NovelPing") still derives
 * the book's own name for matching and display. */
function titleFromLibraryPath(p) {
  const file = String(p || "").split("/").pop() || "";
  return cleanBookTitle(
    file
      .replace(/\.epub(\.txt)?$/i, "")
      .replace(/-[a-z0-9]{6}$/i, "")
      .replace(/[_-]+/g, " ")
      .trim()
  );
}

/** All stored EPUBs whose derived title matches the given book title. */
async function findLibraryCopies(title) {
  const key = libraryTitleKey(title);
  if (!key) return [];
  const idx = await getLibraryIndex();
  if (!idx || !Array.isArray(idx.f)) return [];
  return idx.f
    .filter(([p]) => /\.epub$/i.test(p) && libraryTitleKey(titleFromLibraryPath(p)) === key)
    .map(([p, size]) => ({ path: p, size: typeof size === "number" ? size : 0 }));
}

const shareAttempts = new Map(); // ip -> [timestamps]
app.post("/api/library/share", express.raw({ type: "*/*", limit: "45mb" }), async (req, res) => {
  try {
    const ip = String(req.ip || "").trim();
    const now = Date.now();
    const hits = (shareAttempts.get(ip) || []).filter((t) => now - t < 3600_000);
    if (hits.length >= 10) {
      return res.status(429).json({ error: "Too many uploads from this connection — please try again in an hour." });
    }
    hits.push(now);
    shareAttempts.set(ip, hits);

    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length === 0) return res.status(400).json({ error: "No file received." });
    if (!isEpubBuffer(buf)) return res.status(400).json({ error: "That file is not a valid EPUB." });

    const title = decodeURIComponent(String(req.headers["x-book-title"] || "Shared Book")).slice(0, 160);
    const by = decodeURIComponent(String(req.headers["x-shared-by"] || "Reader")).slice(0, 60);

    // Duplicate handling: if the library already holds this title, don't
    // store another copy. The upload replaces the stored copies only when
    // it is strictly better on BOTH measures the owner cares about — a
    // bigger file AND more chapters than the biggest stored copy. Any doubt
    // (unreadable EPUB, unknown chapter counts, index unavailable) keeps
    // the stored copy and simply thanks the sharer.
    const copies = await findLibraryCopies(title).catch((e) => {
      console.warn("[library-share] copy lookup failed:", e.message);
      return [];
    });
    if (copies.length) {
      const biggest = copies.reduce((a, b) => (b.size > a.size ? b : a));
      let better = false;
      let newChapters = 0;
      let oldChapters = 0;
      if (buf.length > biggest.size) {
        newChapters = await countEpubChapters(buf);
        if (newChapters > 0) {
          const existing = await downloadFromLibrary(biggest.path).catch(() => null);
          if (existing) {
            oldChapters = await countEpubChapters(existing);
            better = oldChapters > 0 && newChapters > oldChapters;
          }
        }
      }
      if (!better) {
        return res.json({
          ok: true,
          action: "duplicate",
          path: biggest.path,
          url: `https://huggingface.co/datasets/prasaduser/webtoepub-library/resolve/main/${biggest.path}?download=true`,
        });
      }
      // Save the better copy first, then remove the old ones, so the title
      // is never missing from the library in between.
      const out = await uploadToLibrary(buf, `${title}.epub`, { title, source: "forum-share", author: by });
      const removed = [];
      for (const c of copies) {
        try {
          await deleteFromLibrary(c.path);
          removed.push(c.path);
        } catch (e) {
          console.error("[library-share] failed to remove old copy", c.path, e.message);
        }
      }
      refreshLibraryIndex();
      return res.json({ ok: true, action: "replaced", path: out.path, url: out.url, removed, newChapters, oldChapters });
    }

    const out = await uploadToLibrary(buf, `${title}.epub`, { title, source: "forum-share", author: by });
    refreshLibraryIndex();
    res.json({ ok: true, action: "saved", path: out.path, url: out.url });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get("/api/stats", (req, res) => {
  const now = Date.now();
  const uid = String(req.query.uid || "").slice(0, 64);
  const origin = String(req.query.origin || "").toLowerCase();

  // Track the visitor
  if (uid) visitors.set(uid, now);

  // Clean up stale visitors
  for (const [id, seen] of visitors) {
    if (now - seen > VISITOR_TTL_MS) visitors.delete(id);
  }

  // Active jobs: global across all origins (server-wide)
  let activeJobs = 0;
  for (const job of jobs.values()) {
    if (job.status === "queued" || job.status === "running") activeJobs++;
  }

  // Active users: total global users across all domains
  const globalUsers = Math.max(visitors.size, uid ? 1 : 0);

  res.json({
    activeJobs,
    activeUsers: globalUsers,
    // Visitor ids (random per-browser tokens, not personal data) so the
    // frontend can UNION the sets from several backends: one visitor
    // polls every backend, so summing the counts would count them twice.
    visitors: [...visitors.keys()].slice(0, 5000),
    totalJobs: jobs.size
  });
});

// Every domain the backend can parse (hand-written parsers + the generated
// selector table extracted from the WebToEpub parser library).
app.get("/api/sites", (_req, res) => {
  const domains = supportedDomains();
  res.json({ count: domains.length, domains });
});

// Selector config for one host, useful for debugging an unsupported site.
app.get("/api/sites/lookup", (req, res) => {
  const url = String(req.query.url || "");
  let hostname = url;
  try {
    hostname = new URL(url.includes("://") ? url : `https://${url}`).hostname;
  } catch {
    /* treat the input as a bare hostname */
  }
  res.json({ hostname, config: lookupSiteConfig(hostname) });
});

// Admin Panel: probe the most-used novel sites and report which ones answer
// from this server right now. A site that returns a Cloudflare challenge or
// an error here is the same one whose jobs will fail with the anti-bot
// message — this surfaces it before a user hits it.
const HEALTH_PROBE_SITES = [
  "novelfull.com",
  "freewebnovel.com",
  "novelfire.net",
  "readnovel.eu",
  "webnovel.com",
  "scribblehub.com",
  "wuxiaworld.site",
  "novgo.net",
  "novelbuddy.com",
  "novelarrow.com",
  "lunoxscans.com",
  "mvlempyr.io",
  "nobadnovel.com",
  "lightnovel.to",
  "fanfiction.net",
];
app.get("/api/sites/health", async (_req, res) => {
  const probe = async (domain) => {
    const started = Date.now();
    try {
      // smartGetText uses the server's own proxy routes (CF Worker, Lovable,
      // CodeTabs, corsproxy, direct), so this tests what conversions will
      // actually hit — a plain fetch would fail on Cloudflare sites even
      // when the server can read them fine.
      const text = await smartGetText(`https://${domain}/`, 5000, 12000);
      const blocked = /just a moment|attention required|checking your browser|cloudflare|verify you are human/i.test(
        String(text || "").slice(0, 2000),
      );
      return {
        domain,
        ok: !blocked && String(text || "").length > 500,
        status: blocked ? 403 : 200,
        blocked,
        ms: Date.now() - started,
      };
    } catch (e) {
      return { domain, ok: false, status: 0, blocked: false, ms: Date.now() - started, error: String(e?.message || e).slice(0, 120) };
    }
  };
  const results = await Promise.all(HEALTH_PROBE_SITES.map(probe));
  res.json({ at: Date.now(), sites: results });
});

// Admin Panel: restart this backend. The platform (Heroku / Northflank /
// Render) restarts a process that exits, so the service comes back on its
// own. The response is flushed first, then the process exits.
app.post("/api/admin/restart", async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  res.json({ ok: true, restarting: true });
  setTimeout(() => process.exit(1), 500);
});

// Search the lncrawl catalogue (existing novels only — no cross-source
// search job). Uses the server-held lncrawl login (LNCRAWL_EMAIL /
// LNCRAWL_PASSWORD in the server config).
app.get("/api/lncrawl/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchLncrawl(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search noveli.to's catalogue (open API, no login).
app.get("/api/noveli/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchNoveli(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search novelroll.com's catalogue (parses the /book?q=... page).
app.get("/api/novelroll/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchNovelRoll(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search novelping.com's catalogue (GET /ajax/search-novel?keyword=...).
app.get("/api/novelping/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchNovelPing(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search readnovel.eu's catalogue (GET /search?q=...; results in
// __NEXT_DATA__ pageProps.result.items).
app.get("/api/readnoveleu/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchReadNovelEu(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search nobadnovel.com's catalogue (paginated /series listing, filtered by title).
app.get("/api/nobadnovel/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchNoBadNovel(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search mvlempyr.io's catalogue (WP catalogue API, cached 6 h in memory).
app.get("/api/mvlempyr/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchMvlempyr(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search read-novel.com's catalogue (POST /e/search/index.php).
app.get("/api/readnovel/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchReadNovel(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search alphapolis.co.jp (GET /search?query=...; results normalized to
// the /novel/<novelId> work page).
app.get("/api/alphapolis/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchAlphapolis(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search asianovel.net (GET /?s=...; results are <article> cards linking
// to /story/<id>/).
app.get("/api/asianovel/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchAsianovel(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search dasuitl.com (GET /?s=...; only type-page novel pages are
// returned, not chapter posts).
app.get("/api/dasuitl/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchDasuitl(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search novelbuddy.com/.me (JSON API api.novelbuddy.me/titles/search).
app.get("/api/novelbuddy/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchNovelbuddy(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search novelphoenix.com (GET /search?keyword=...&type=title).
app.get("/api/novelphoenix/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchNovelphoenix(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search truyenfull.live (GET /tim-kiem/?tukhoa=...).
app.get("/api/truyenfull/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchTruyenfull(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// Search chireads.com (French, GET /search?x=0&y=0&name=...).
app.get("/api/chireads/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchChireads(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search novelfrance.fr (French JSON API /api/search?q=...).
app.get("/api/novelfrance/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchNovelFrance(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Search xperimentalhamid.com (WordPress blog, GET /?s=...).
app.get("/api/xperimentalhamid/search", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    const limit = Math.min(
      Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
      50
    );
    const results = await searchXperimentalhamid(q, limit);
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── wpd.my 34-site searches (6 Dec 2026) ────────────────────────────────────
// eFiction POST search.php (9): psychfic, siye, midnightwhispers, mtt,
// narutofic, walkingtheplank, whofic (GET), gluttonyfiction, lumos.
// WordPress GET /?s= (3): pmdfanfiction, touchfluffytail, trekfanfiction.
// XenForo GET (1): althistory. Singles (6): mediaminer, fictionalley,
// storiesofarda, readonlymind, adultfanfiction, masseffect2.
const wpdSearchRoutes = [
  ["/api/psychfic/search", searchPsychfic],
  ["/api/siye/search", searchSiye],
  ["/api/midnightwhispers/search", searchMidnightwhispers],
  ["/api/mtt/search", searchMtt],
  ["/api/narutofic/search", searchNarutofic],
  ["/api/walkingtheplank/search", searchWalkingtheplank],
  ["/api/whofic/search", searchWhofic],
  ["/api/gluttonyfiction/search", searchGluttonyfiction],
  ["/api/mediaminer/search", searchMediaminer],
  ["/api/althistory/search", searchAlthistory],
  ["/api/pmdfanfiction/search", searchPmdfanfiction],
  ["/api/touchfluffytail/search", searchTouchfluffytail],
  ["/api/trekfanfiction/search", searchTrekfanfiction],
  ["/api/fictionalley/search", searchFictionalley],
  ["/api/storiesofarda/search", searchStoriesofarda],
  ["/api/readonlymind/search", searchReadonlymind],
  ["/api/adultfanfiction/search", searchAdultfanfiction],
  ["/api/masseffect2/search", searchMasseffect2],
];
for (const [path, fn] of wpdSearchRoutes) {
  app.get(path, async (req, res) => {
    try {
      const q = String(req.query.q || "").trim();
      if (!q) return res.status(400).json({ error: "q required" });
      const limit = Math.min(
        Math.max(parseInt(String(req.query.limit || "10"), 10) || 10, 1),
        50
      );
      const results = await fn(q, limit);
      res.json({ results });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });
}

// ── CORS proxy ────────────────────────────────────────────────────────────────
// The browser can't fetch most novel sites directly due to CORS restrictions.
// This endpoint forwards the raw response so the browser's WebToEpub engine
// (with all 386 parsers) can process the HTML/JSON locally.
// Replaces the need for third-party public CORS proxies.
// Few slow backup fetches at once, so one blocked site never stalls a search.
let proxyFallbacks = 0;

// Altare shadow-backend egress fallback (2026-12-21 probe: 21 of the 37
// routes Heroku's egress cannot reach answer cleanly from Altare's Prague
// egress). Dormant unless ALTARE_PROXY_URL is set (e.g.
// http://cz-prg01.altare.global:25469). For the hosts below, when this
// backend's own fetch is blocked or fails, the same /api/proxy request is
// retried through the Altare backend before the slower smartGetText routes.
// The x-altare-fallback header stops the Altare backend from bouncing the
// request back here (no proxy loops).
const ALTARE_PROXY_URL = (process.env.ALTARE_PROXY_URL || "").trim().replace(/\/$/, "");
const ALTARE_PROXY_HOSTS = new Set(
  (process.env.ALTARE_PROXY_HOSTS ||
    "asianhobbyist.com,dummynovels.com,fanmtl.com,fannovel.com,fannovels.com,fansmtl.com,ilwxs.com,m.88xiaoshuo.net,m.ilwxs.com,m.ttshu8.com,m.xpaoshuba.com,ncode.syosetu.com,novelib.com,novelingua.com,piaotia.com,ptwxz.com,readhive.org,ttshu8.com,universalnovel.com,xbanxia.cc,xpaoshuba.com")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
);
let altareFallbacks = 0;
function altareCoversHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^www\./, "");
  if (ALTARE_PROXY_HOSTS.has(h)) return true;
  for (const base of ALTARE_PROXY_HOSTS) {
    if (h.endsWith(`.${base}`)) return true;
  }
  return false;
}
async function tryAltareProxy(target) {
  if (!ALTARE_PROXY_URL || altareFallbacks >= 6) return null;
  let host = "";
  try {
    host = new URL(target).hostname;
  } catch {
    return null;
  }
  if (!altareCoversHost(host)) return null;
  altareFallbacks++;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const resp = await fetch(`${ALTARE_PROXY_URL}/api/proxy?url=${encodeURIComponent(target)}`, {
      headers: { "x-altare-fallback": "1" },
      signal: ctrl.signal,
    });
    if (!resp.ok) return null;
    const text = await resp.text();
    if (!text || text.length < 200) return null;
    if (/<title>Just a moment|cf-chl|challenge-platform/i.test(text.slice(0, 4000))) return null;
    return text;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    altareFallbacks--;
  }
}
// Peer fetch (2026-12-21): our own second backend (Altare shadow) asks this
// backend to fetch a page from its egress when its direct route is walled,
// and vice versa. Token-authenticated, server-to-server only; the fetch runs
// the full route ladder minus peer routes, so peers never loop. Disabled
// (404) unless PEER_FETCH_TOKEN is set.
app.post("/api/peer/fetch", async (req, res) => {
  const token = (process.env.PEER_FETCH_TOKEN || "").trim();
  if (!token) return res.status(404).json({ error: "peer fetch disabled" });
  if (String(req.get("x-peer-token") || "") !== token) {
    return res.status(401).json({ error: "bad peer token" });
  }
  const target = String(req.body?.url || "");
  try {
    const url = new URL(target);
    if (!["http:", "https:"].includes(url.protocol)) {
      return res.status(400).json({ error: "only http/https allowed" });
    }
  } catch {
    return res.status(400).json({ error: "invalid url" });
  }
  try {
    const isPost = String(req.body?.method || "GET").toUpperCase() === "POST";
    // Warm-up GET before a POST (same-host only): seeds this peer's cookie
    // jar so EmpireCMS/Jieqi searches return results instead of the cold
    // "No relevant content" page. Lets a backup peer cover POST search if
    // the Altare proxy fallback is down.
    if (isPost && req.body?.warmup) {
      try {
        const w = new URL(String(req.body.warmup));
        if (["http:", "https:"].includes(w.protocol) && w.hostname === new URL(target).hostname) {
          await warmJar(w.href);
        }
      } catch { /* warm-up is best-effort */ }
    }
    const html = isPost
      ? await httpPostText(target, String(req.body?.body ?? ""), String(req.body?.contentType || "application/x-www-form-urlencoded"))
      : await peerFetchHtmlLocal(target);
    res.json({ html });
  } catch (e) {
    res.status(e?.blocked ? 403 : 502).json({ error: e?.message || "peer fetch failed", blocked: Boolean(e?.blocked) });
  }
});

app.get("/api/proxy", async (req, res) => {
  const target = String(req.query.url || "");
  if (!target) return res.status(400).json({ error: "url required" });
  const badTarget = await publicUrlErrorAsync(target);
  if (badTarget) return res.status(400).json({ error: badTarget });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    // Lncrawl's API needs auth; the server holds the login (Heroku
    // config), so inject it here for the browser engine's parser calls.
    // The credential never reaches the browser.
    let lncrawlAuth = null;
    try {
      if (new URL(target).hostname === "lncrawl.bitanon.dev") {
        lncrawlAuth = lncrawlAuthHeader();
      }
    } catch {
      /* invalid url already handled above */
    }
    const upstream = await fetch(target, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Accept-Encoding": "gzip, deflate, br",
        "Cache-Control": "no-cache",
        "Pragma": "no-cache",
        "Upgrade-Insecure-Requests": "1",
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "none",
        "Sec-Fetch-User": "?1",
        "Sec-Ch-Ua": '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
        "Sec-Ch-Ua-Mobile": "?0",
        "Sec-Ch-Ua-Platform": '"Windows"',
        ...(req.headers["x-proxy-cookie"] ? { Cookie: String(req.headers["x-proxy-cookie"]) } : {}),
        ...(lncrawlAuth ? { Authorization: lncrawlAuth } : {}),
      },
      redirect: "follow",
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    // Forward content-type so browser parses correctly
    const ct = upstream.headers.get("content-type") || "text/html";
    res.setHeader("Content-Type", ct);
    res.setHeader("Access-Control-Allow-Origin", "*");
    const buf = Buffer.from(await upstream.arrayBuffer());
    const blocked = upstream.status === 403 || upstream.status === 429 || upstream.status >= 500 ||
      /<title>Just a moment|cf-chl|challenge-platform/i.test(buf.subarray(0, 4000).toString());
    if (blocked && !req.headers["x-altare-fallback"]) {
      const viaAltare = await tryAltareProxy(target);
      if (viaAltare) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Access-Control-Allow-Origin", "*");
        return res.status(200).send(viaAltare);
      }
    }
    if (blocked && proxyFallbacks < 6) {
      proxyFallbacks++;
      try {
        const html = await smartGetText(target, 5000, 12000);
        if (html && !/<title>Just a moment/i.test(html.slice(0, 4000))) {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          return res.status(200).send(html);
        }
      } catch {} finally { proxyFallbacks--; }
    }
    // GBK/Big5 pages (Jieqi CN sites) arrive without a charset header; the
    // browser would decode them as UTF-8 mojibake. Re-serve text bodies
    // decoded with the declared/sniffed charset as UTF-8.
    if (/text\/html|text\/plain/i.test(ct)) {
      try {
        const { text, declared } = await decodeBodyText(new Response(buf, { headers: { "content-type": ct } }));
        if (declared) {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          return res.status(upstream.status).send(text);
        }
      } catch { /* fall through to raw bytes */ }
    }
    res.status(upstream.status);
    res.send(buf);
  } catch (e) {
    clearTimeout(timer);
    if (!req.headers["x-altare-fallback"]) {
      const viaAltare = await tryAltareProxy(target);
      if (viaAltare) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.status(200).send(viaAltare);
      }
    }
    if (proxyFallbacks < 6) try {
      proxyFallbacks++;
      const html = await smartGetText(target, 5000, 12000);
      proxyFallbacks--;
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.status(200).send(html);
    } catch { proxyFallbacks--; }
    res.status(502).json({ error: e.message });
  }
});

// Stealth fetch (curl_cffi TLS fingerprint / cloudscraper / Tor).
// Available where the Python sidecar runs (Hugging Face image); the Heroku
// dyno calls this endpoint remotely so both backends get the same power.
app.get("/api/stealth", async (req, res) => {
  const target = String(req.query.url || "");
  try {
    const u = new URL(target);
    if (!["http:", "https:"].includes(u.protocol)) throw new Error("bad protocol");
  } catch {
    return res.status(400).json({ error: "invalid url" });
  }
  const tor = String(req.query.tor || "auto");
  const timeout = Math.min(Number(req.query.timeout) || 45, 90) * 1000;
  try {
    const html = await stealthGet(target, timeout, tor);
    if (!html) return res.status(502).json({ error: "stealth routes exhausted" });
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.send(html);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Also handle POST proxying (needed for API-style parser endpoints)
app.post("/api/proxy", express.raw({ type: "*/*", limit: "2mb" }), async (req, res) => {
  const target = String(req.query.url || "");
  if (!target) return res.status(400).json({ error: "url required" });
  const badTarget = await publicUrlErrorAsync(target);
  if (badTarget) return res.status(400).json({ error: badTarget });
  if (req.headers["x-proxy-warmup"] && await publicUrlErrorAsync(String(req.headers["x-proxy-warmup"]))) {
    return res.status(400).json({ error: "warmup address not allowed" });
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    // EmpireCMS/Jieqi search flows POST, set a session cookie, then redirect
    // to a results page that reads that cookie. Node fetch drops cookies
    // across redirects, so follow them manually carrying the cookie jar
    // (2026-12-21: fanmtl search returned "No relevant content" without it).
    const jar = new Map();
    if (req.headers["x-proxy-cookie"]) {
      for (const pair of String(req.headers["x-proxy-cookie"]).split(";")) {
        const eq = pair.indexOf("=");
        if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    }
    let url = target;
    let method = "POST";
    let body = req.body;
    let upstream = null;
    // Warm-up GET (x-proxy-warmup): EmpireCMS search only honours the POST
    // when the session cookie from the search page rides along — a real
    // browser visit to fanmtl /search.html then POST returned 173 results,
    // while a cold POST returns "No relevant content" (2026-12-21).
    if (req.headers["x-proxy-warmup"]) {
      try {
        const warm = await fetch(String(req.headers["x-proxy-warmup"]), {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36",
            Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
          },
          redirect: "follow",
          signal: ctrl.signal,
        });
        const warmCookies = warm.headers.getSetCookie ? warm.headers.getSetCookie() : [];
        for (const sc of warmCookies) {
          const pair = String(sc).split(";")[0];
          const eq = pair.indexOf("=");
          if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
        }
        await warm.arrayBuffer().catch(() => {});
      } catch { /* warm-up is best-effort */ }
    }
    for (let hop = 0; hop <= 3; hop++) {
      upstream = await fetch(url, {
        method,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36",
          ...(method === "POST" ? { "Content-Type": req.headers["content-type"] || "application/json" } : {}),
          Accept: "text/html,application/xhtml+xml,application/json, text/plain, */*",
          "Accept-Language": "en-US,en;q=0.9",
          ...(jar.size ? { Cookie: [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
          ...(req.headers["x-proxy-origin"] ? { Origin: String(req.headers["x-proxy-origin"]), Referer: String(req.headers["x-proxy-origin"]) + "/" } : {}),
        },
        body: method === "POST" ? body : undefined,
        redirect: "manual",
        signal: ctrl.signal,
      });
      const setCookies = upstream.headers.getSetCookie ? upstream.headers.getSetCookie() : [];
      for (const sc of setCookies) {
        const pair = String(sc).split(";")[0];
        const eq = pair.indexOf("=");
        if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
      const loc = upstream.headers.get("location");
      if (![301, 302, 303, 307, 308].includes(upstream.status) || !loc || hop === 3) break;
      url = new URL(loc, url).href;
      if (upstream.status === 303 || ((upstream.status === 301 || upstream.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      await upstream.arrayBuffer().catch(() => {}); // drain
    }
    clearTimeout(timer);
    const buf = Buffer.from(await upstream.arrayBuffer());
    // Blocked POST (e.g. Jieqi/EmpireCMS search behind a wall on this
    // egress): retry through the Altare backend's POST proxy, mirroring the
    // GET fallback. Dormant without ALTARE_PROXY_URL.
    const blocked = upstream.status === 403 || upstream.status === 429 || upstream.status >= 500 ||
      /<title>Just a moment|cf-chl|challenge-platform/i.test(buf.subarray(0, 4000).toString());
    if (blocked && ALTARE_PROXY_URL && !req.headers["x-altare-fallback"]) {
      let host = "";
      try { host = new URL(target).hostname; } catch { /* invalid handled above */ }
      if (host && altareCoversHost(host)) {
        try {
          const ctrl2 = new AbortController();
          const timer2 = setTimeout(() => ctrl2.abort(), 15000);
          const alt = await fetch(`${ALTARE_PROXY_URL}/api/proxy?url=${encodeURIComponent(target)}`, {
            method: "POST",
            headers: {
              "Content-Type": req.headers["content-type"] || "application/x-www-form-urlencoded",
              "x-altare-fallback": "1",
              ...(req.headers["x-proxy-origin"] ? { "x-proxy-origin": String(req.headers["x-proxy-origin"]) } : {}),
              ...(req.headers["x-proxy-warmup"] ? { "x-proxy-warmup": String(req.headers["x-proxy-warmup"]) } : {}),
            },
            body: req.body,
            signal: ctrl2.signal,
          });
          clearTimeout(timer2);
          if (alt.ok) {
            const altBuf = Buffer.from(await alt.arrayBuffer());
            if (altBuf.length >= 200 && !/<title>Just a moment|cf-chl|challenge-platform/i.test(altBuf.subarray(0, 4000).toString())) {
              res.setHeader("Content-Type", alt.headers.get("content-type") || "text/html; charset=utf-8");
              res.setHeader("Access-Control-Allow-Origin", "*");
              return res.status(200).send(altBuf);
            }
          }
        } catch { /* fall through to the upstream response */ }
      }
    }
    if (blocked && !req.headers["x-peer-hop"]) {
      const viaPeer = await peerPostHtml(target, Buffer.isBuffer(req.body) ? req.body.toString("utf8") : String(req.body ?? ""), req.headers["content-type"] || "application/x-www-form-urlencoded", req.headers["x-proxy-warmup"] ? String(req.headers["x-proxy-warmup"]) : undefined).catch(() => null);
      if (viaPeer && !/<title>Just a moment|cf-chl|challenge-platform/i.test(viaPeer.slice(0, 4000))) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Access-Control-Allow-Origin", "*");
        return res.status(200).send(viaPeer);
      }
    }
    const ct = upstream.headers.get("content-type") || "application/json";
    res.setHeader("Content-Type", ct);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.status(upstream.status);
    res.send(buf);
  } catch (e) {
    clearTimeout(timer);
    res.status(502).json({ error: e.message });
  }
});

// Fast TOC listing — streams chapter batches via NDJSON so Heroku's 30 s
// router timeout is never hit. Each line is a JSON object:
//   {"type":"chapters", "items":[{url,title},...]}  — zero or more times
//   {"type":"meta",     ...}                          — once
//   {"type":"done"}                                   — always last
// The legacy GET /api/toc still works but buffers all chapters first (kept
// for backward-compat with older front-end versions).
// Short-lived TOC cache shared by the stream and legacy endpoints. The
// client falls back from the stream to /api/toc whenever the stream errors
// or stalls; without this, that fallback re-crawls every TOC page (and every
// site request) from scratch seconds after the first crawl finished.
const tocCache = new Map(); // key -> { at, promise }
function getTocCached(url, selector) {
  const key = `${url}\n${selector || ""}`;
  const hit = tocCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.promise;
  const promise = Promise.all([fetchChapterLinks(url, selector), fetchBookMeta(url)]).then(
    ([chapters, meta]) => ({ chapters, meta })
  );
  tocCache.set(key, { at: Date.now(), promise });
  // A failed crawl is only worth reusing for ~10s (long enough for the
  // client's immediate fallback, short enough not to mask a recovery).
  promise.catch(() => {
    const cur = tocCache.get(key);
    if (cur && cur.promise === promise) cur.at = Date.now() - 50_000;
  });
  if (tocCache.size > 50) tocCache.delete(tocCache.keys().next().value);
  return promise;
}

app.get("/api/toc/stream", async (req, res) => {
  const url = String(req.query.url || "");
  if (!url) {
    res.status(400).json({ error: "url required" });
    return;
  }
  const premium = premiumSiteWarning(url);
  if (premium) return res.status(400).json({ error: premium });
  const badUrl = await publicUrlErrorAsync(url);
  if (badUrl) return res.status(400).json({ error: badUrl });
  res.setHeader("Content-Type", "application/x-ndjson");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  let closed = false;
  let heartbeat;
  req.on("close", () => { closed = true; clearInterval(heartbeat); });
  const flush = (obj) => { if (!closed && !res.writableEnded) { try { res.write(JSON.stringify(obj) + "\n"); res.flush?.(); } catch { closed = true; } } };
  // Heroku drops a response that sends no bytes for 55s (H15), which made the
  // browser give up and fetch the chapter list again. Keep it alive.
  flush({ type: "ping" });
  heartbeat = setInterval(() => flush({ type: "ping" }), 15_000);

  try {
    const { chapters, meta } = await getTocCached(url, String(req.query.selector || ""));
    // Send in batches of 100 so the client can start showing chapters early.
    const BATCH = 100;
    for (let i = 0; i < chapters.length; i += BATCH) {
      flush({ type: "chapters", items: chapters.slice(i, i + BATCH) });
    }
    flush({ type: "meta", ...meta });
  } catch (e) {
    flush({ type: "error", message: e.message });
  }
  clearInterval(heartbeat);
  flush({ type: "done" });
  res.end();
});


// Premium/paywalled sites we deliberately do not support (his word
// 22 Dec 2026: webnovel is premium, they will never allow scraping —
// warn the user and leave it). Checked before any fetch work starts.
const UNSUPPORTED_PREMIUM_HOSTS = ["webnovel.com"];
function premiumSiteWarning(url) {
  let host = "";
  try { host = new URL(String(url || "")).hostname.toLowerCase(); } catch { return null; }
  if (!UNSUPPORTED_PREMIUM_HOSTS.some((h) => host === h || host.endsWith("." + h))) return null;
  return "Webnovel is a premium site — its chapters are paywalled, so we can't convert books from there. Please use a free site instead.";
}

// Legacy buffered endpoint (kept for compat — times out on very large TOCs).
app.get("/api/toc", async (req, res) => {
  try {
    const url = String(req.query.url || "");
    if (!url) return res.status(400).json({ error: "url required" });
    const premium = premiumSiteWarning(url);
    if (premium) return res.status(400).json({ error: premium });
    // Heroku's router kills requests at 30s with an HTML 503, leaving the
    // client hanging; answer with JSON before that so it can fall back fast.
    const timeout = new Promise((_, rej) =>
      setTimeout(() => rej(Object.assign(new Error("Site took too long to respond"), { code: 504 })), 24_000)
    );
    const toc = getTocCached(url, String(req.query.selector || ""));
    const chapters = await Promise.race([toc.then((r) => r.chapters), timeout]);
    const meta = await Promise.race([
      toc.then((r) => r.meta).catch(() => ({})),
      new Promise((r) => setTimeout(() => r({}), 3000)),
    ]);
    res.json({ chapters, meta });
  } catch (e) {
    if (!res.headersSent) res.status(e.code === 504 ? 504 : 500).json({ error: e.message });
  }
});

// Single chapter (used by the live reader)
app.get("/api/chapter", async (req, res) => {
  try {
    const url = String(req.query.url || "");
    if (!url) return res.status(400).json({ error: "url required" });
    const premium = premiumSiteWarning(url);
    if (premium) return res.status(400).json({ error: premium });
    const content = await fetchChapterContent(url, String(req.query.selector || ""));
    res.json({ content });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Start a conversion job
app.post("/api/jobs", async (req, res) => {
  const {
    tocUrl = "",
    chapters: providedChapters,
    metadata = {},
    options = {},
    selector = "",
    uid = "",
  } = req.body || {};

  if (!tocUrl && !Array.isArray(providedChapters)) {
    return res.status(400).json({ error: "tocUrl or chapters required" });
  }
  const premium = premiumSiteWarning(tocUrl || "")
    || (Array.isArray(providedChapters) ? providedChapters.map((c) => premiumSiteWarning(c?.url || "")).find(Boolean) : null);
  if (premium) return res.status(400).json({ error: premium });
  if (tocUrl) {
    const badUrl = await publicUrlErrorAsync(tocUrl);
    if (badUrl) return res.status(400).json({ error: badUrl });
  }
  if (Array.isArray(providedChapters) && providedChapters.length > 20000) {
    return res.status(400).json({ error: "too many chapters in one job (max 20000)" });
  }

  // TruyenFull serves Vietnamese translations: tag the title with the
  // language (this site only) so the converted EPUB and its library copy
  // are saved as e.g. "Đấu Phá Thương Khung (Vietnamese)". The search
  // result already carries the suffix; this covers direct URL pastes
  // too. Appends only once. Mutating metadata here flows into the job
  // title, the EPUB filename, the EPUB's own title (which names the
  // library copy) and the retry spec.
  if (/truyenfull\./i.test(String(tocUrl || ""))) {
    const t = String(metadata.title || "").trim();
    if (t && !/\(Vietnamese\)\s*$/i.test(t)) metadata.title = `${t} (Vietnamese)`;
  }

  const id = crypto.randomUUID();
  const job = {
    id,
    status: "queued",
    phase: "Queued",
    total: Array.isArray(providedChapters) ? providedChapters.length : 0,
    completed: 0,
    failed: 0,
    title: metadata.title || "Untitled",
    error: null,
    size: 0,
    filename: `${sanitizeFilename(metadata.title || "book")}.epub`,
    file: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    // Source link + the submitter's per-browser visitor id (random token,
    // not personal data) so the Admin Panel can show who submitted a job.
    // chapterRange + selector ride along so the panel can retry a failed
    // job with the exact same scope.
    tocUrl: String(tocUrl || ""),
    uid: String(uid || "").slice(0, 64),
    chapterRange: options?.chapterRange || null,
    selector: String(selector || ""),
  };
  const spec = { tocUrl, providedChapters, metadata, options, selector };
  jobs.set(id, job);
  jobSpecs.set(id, spec);
  persistJob(job, true);
  res.status(202).json(publicJob(job));

  startJob(job, spec);
});

// Keep 40 jobs moving; shared fetch/packing pools bound the expensive work.
const MAX_ACTIVE_JOBS = Number(process.env.MAX_ACTIVE_JOBS || DEFAULT_MAX_ACTIVE_JOBS);
let activeJobs = 0;
const JOB_IDLE_MS = Number(process.env.JOB_IDLE_MS || 5 * 60 * 1000);
const JOB_MAX_MS = Number(process.env.JOB_MAX_MS || 60 * 60 * 1000);
// Other backends running this same service (comma-separated base URLs —
// the Northflank URL on Heroku and the Heroku URL on Northflank). On
// restart, before resuming a job, this backend asks each peer whether it
// already has the job, so two backends never convert the same book at
// once. Empty = single backend, no checks.
const PEER_BACKENDS = (process.env.PEER_BACKEND_URLS || "")
  .split(",")
  .map((s) => s.trim().replace(/\/$/, ""))
  .filter(Boolean);
const jobQueue = [];
function pumpJobs() {
  while (activeJobs < MAX_ACTIVE_JOBS && jobQueue.length) {
    if (!jobs.has(jobQueue[0].job.id)) { jobQueue.shift(); continue; }
    const { job, spec } = jobQueue.shift();
    if (job.status === "cancelled") continue;
    activeJobs++;
    // Free the slot even if a fetch hangs forever, or when a job sits idle.
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      clearInterval(watchdog);
      activeJobs--;
      // Spec deleted in runJob finally path below, not here: watchdog
      // release while convertJob still runs must not lose the spec.
      if (global.gc) try { global.gc(); } catch { /* ignore */ }
      pumpJobs();
    };
    const startedAt = Date.now();
    // Big books need more than the 1 h default: noveli's 1,583-chapter
    // My Longevity Simulation hit the watchdog at 60:07 with every
    // chapter processed but no EPUB (2026-12-09). Jobs over 1,000
    // chapters get twice the default limit.
    const jobMaxMs = (job.total || 0) > 1000 ? 2 * JOB_MAX_MS : JOB_MAX_MS;
    const watchdog = setInterval(() => {
      const idle = Date.now() - (job.lastProgressAt || job.updatedAt || startedAt);
      const total = Date.now() - startedAt;
      if (job.status === "cancelled" || idle > JOB_IDLE_MS || total > jobMaxMs) {
        job.stopped = true;
        if (job.status !== "done" && job.status !== "cancelled") {
          job.status = "error";
          job.error = idle > JOB_IDLE_MS ? "Stalled: no progress for too long" : "Took too long";
          job.updatedAt = Date.now();
          persistJob(job, true);
        }
        release();
      }
    }, 15000);
    runJob(job, spec)
      .catch((e) => {
        if (job.status === "done" || job.status === "cancelled") return;
        job.status = "error";
        job.error = e.message;
        job.updatedAt = Date.now();
        persistJob(job, true);
      })
      .finally(() => {
        jobSpecs.delete(job.id);
        release();
      });
  }
}
function startJob(job, spec) {
  jobQueue.push({ job, spec });
  if (activeJobs >= MAX_ACTIVE_JOBS) {
    job.phase = `queued (${jobQueue.length} ahead)`;
    job.updatedAt = Date.now();
  }
  pumpJobs();
  return Promise.resolve();
}

/** A spooled chapter file counts as reusable only if a previous run wrote it
 * completely (chapter files are full XHTML documents). */
async function spoolIsComplete(file) {
  try {
    const fh = await fs.promises.open(file, "r");
    try {
      const st = await fh.stat();
      if (st.size < 100) return false;
      const buf = Buffer.alloc(32);
      await fh.read(buf, 0, 32, st.size - 32);
      return buf.toString("utf8").includes("</html>");
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

async function runJob(job, spec) {
  const chapterDir = path.join(OUT_DIR, `${job.id}-chapters`);
  await fs.promises.mkdir(chapterDir, { recursive: true });
  // Heartbeat: job.updatedAt must keep moving while ANY chapter is in flight,
  // not only when one completes — a single slow chapter (multi-route fetches,
  // long timeouts) could otherwise exceed the idle limit and get the whole
  // job marked "stalled" while it is actively downloading.
  // Progress = a chapter completed/failed or a phase change (touch()).
  // The heartbeat only keeps updatedAt fresh for the UI; it must NOT
  // feed the idle watchdog or a wedged job looks alive forever.
  job.lastProgressAt = Date.now();
  const heartbeat = setInterval(() => {
    job.updatedAt = Date.now();
  }, 30_000);
  let host = "";
  try { host = new URL(spec?.tocUrl || "").hostname; } catch { /* ignore */ }
  const telemetryCtx = newJobTelemetry(host);
  let threw = false;
  try {
    await withJobTelemetry(telemetryCtx, () => convertJob(job, spec, chapterDir));
  } catch (e) {
    threw = true;
    throw e;
  } finally {
    finishJobTelemetry(job, telemetryCtx, job.status === "done" || job.status === "cancelled" ? job.status : threw ? "error" : job.status);
    clearInterval(heartbeat);
    await fs.promises.rm(chapterDir, { recursive: true, force: true });
  }
}

async function convertJob(job, { tocUrl, providedChapters, metadata, options, selector }, chapterDir) {
  const stopped = () => job.cancelled || job.stopped;
  const touch = () => {
    job.updatedAt = Date.now();
    job.lastProgressAt = Date.now();
    persistJob(job);
  };

  job.status = "running";
  job.phase = "Fetching chapter list";
  touch();

  // A big TOC walk legitimately takes minutes with no chapter
  // completions; keep progress fresh during this phase only (the
  // chapter phase reports per chapter, so a wedge there still trips
  // the idle watchdog).
  const tocHeartbeat = setInterval(() => { job.lastProgressAt = Date.now(); }, 60_000);
  let list;
  try {
    if (Array.isArray(providedChapters) && providedChapters.length) recordToc("provided", providedChapters.length);
    list = Array.isArray(providedChapters) && providedChapters.length
      ? providedChapters.map((c, i) =>
          typeof c === "string" ? { url: c, title: `Chapter ${i + 1}` } : c
        )
      : await fetchChapterLinks(tocUrl, selector);
  } finally {
    clearInterval(tocHeartbeat);
    touch();
  }

  if (stopped()) return job.cancelled ? finishCancelled(job) : undefined;

  const range = options.chapterRange;
  if (range && !range.useAll) {
    const found = list.length;
    list = list.slice(Math.max(0, (range.start || 1) - 1), range.end || list.length);
    if (!list.length && found) {
      throw new Error(`Chapter range ${range.start || 1}-${range.end || found} is outside this book's ${found} chapters`);
    }
  }

  if (!list.length) throw new Error("No chapters found for this URL");

  // Differential chapter-selector detection (generic hosts only, no
  // user-supplied selector): compare the first two chapters - page
  // furniture is identical on both, so the container whose text actually
  // differs IS the chapter content. The detected selector is then used
  // for every chapter in this job. Best-effort: any failure falls back
  // to the normal per-chapter path.
  // The main URL is chapter 1 on undefined-parser hosts, but it is a
  // landing page, not a chapter page - never compare it, and never apply
  // a chapter selector to it (it downloads whole, with no selector).
  const normJobUrl = (u) => String(u || "").split("#")[0].replace(/\/$/, "");
  const isMainUrl = (u) => normJobUrl(u) === normJobUrl(tocUrl);
  const realChapters = list.filter((c) => !isMainUrl(c.url));
  let detectedSelector = "";
  if (!selector && realChapters.length >= 2) {
    try {
      const host = new URL(realChapters[0].url).hostname;
      if (siteKey(host) === "generic") {
        const detected = await detectChapterSelectors(realChapters[0].url, realChapters[1].url);
        if (detected?.content) {
          detectedSelector = detected.content;
          job.phase = `Detected chapter selector: ${detectedSelector}`;
          touch();
        }
      }
    } catch {
      /* detection failed - proceed with the normal path */
    }
  }

  job.total = list.length;
  job.phase = `Downloading ${list.length} chapters`;
  touch();

  // Anti-bot fail-fast (2026-11-19): if 10 chapters in a row come back
  // with no readable text, the site is almost certainly blocking the
  // server (anti-bot / Cloudflare) — stop the job at once instead of
  // grinding through every chapter and failing each one. The user gets a
  // clear message instead of a silent 100%-failed job. A real book never
  // has 10 blank chapters in a row, so this cannot fire on a healthy job.
  const EMPTY_STREAK_LIMIT = 10;
  let emptyStreak = 0;
  let antiBotBlocked = false;
  const textOf = (html) =>
    String(html || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
  const noteEmpty = () => {
    emptyStreak++;
    if (emptyStreak >= EMPTY_STREAK_LIMIT) antiBotBlocked = true;
  };
  const noteContent = () => {
    emptyStreak = 0;
    notFoundStreak = 0;
  };

  // Deleted-book fail-fast (2026-12-20): NovelNice removed a book mid-job
  // ("Necromancer Kingdom Building With My Legion", 414 chapters) — the
  // first 43 chapters downloaded, then every chapter answered HTTP 404.
  // A 404 is not a bot wall: waiting cannot bring a deleted chapter back,
  // and counting 404s as empty chapters made the job die with a wrong
  // "anti-bot protection" message after a pointless bot-check pause.
  // 404s now fail their chapter at once; 10 in a row stops the job with
  // an honest not-found message. A single missing chapter in an
  // otherwise healthy book just counts as one failed chapter.
  const NOT_FOUND_STREAK_LIMIT = 10;
  let notFoundStreak = 0;
  let bookGone = false;
  const noteNotFound = () => {
    notFoundStreak++;
    if (notFoundStreak >= NOT_FOUND_STREAK_LIMIT) bookGone = true;
  };

  // Failure-rate auto-close (2026-11-19): a job that fails most of its
  // chapters is doomed — stop it early instead of grinding through the
  // whole book. The anti-bot streak above only fires when chapters come
  // back empty or throw; this catches the rest (chapters that "succeed"
  // with garbage, or fail in a way that resets the streak). Once 20
  // chapters have been attempted and more than 80% failed, the book is
  // not going to convert. A healthy job (low failure rate) never trips
  // this, and a job with a few early failures that then recovers stays
  // under the threshold.
  const FAIL_RATE_MIN_CHAPTERS = 20;
  const FAIL_RATE_LIMIT = 0.8;
  let tooManyFailures = false;
  const checkFailureRate = () => {
    if (job.completed >= FAIL_RATE_MIN_CHAPTERS && job.failed / job.completed > FAIL_RATE_LIMIT) {
      tooManyFailures = true;
    }
  };

  // snowytranslations.com throttles the server IP after a burst of its heavy
  // ~250 KB chapter pages: at full concurrency every fetch fell into the
  // multi-proxy retry cascade and the job appeared stuck (observed frozen at
  // 33 of 317 with all 16 pool slots wedged). Gentle pacing avoids the burst.
  // noveli.to is the same story (2026-11-26): its chapter-detail API
  // rate-limits after a burst of ~8 requests — at 16 concurrent fetches
  // half the chapters came back empty and the anti-bot rule killed the job.
  // 2-at-a-time stays under the burst limit.
  // 2026-12-09: pool 2 proved too slow for big books — My Longevity
  // Simulation (1,583 ch) hit the 1 h watchdog at 60:07 with every chapter
  // processed but no EPUB. 4-at-a-time is still under the ~8 burst limit
  // and halves the fetch time, so noveli gets its own pool of 4; the other
  // gentle sites stay at 2.
  // 2026-11-30: same burst-rate-limit pattern verified live on four more
  // sites — shanghaifantasy.com (died at 35-36%), czbooks.net (4-6%),
  // mydramanovel.com (55-61%), mochistar.org (63-98%) — while sequential
  // chapter fetches from the same backends return real content. So they
  // get the gentle pool too. webnovel.com and fanfiction.net are NOT here:
  // both are hard Cloudflare-blocked on all routes on all three backends,
  // and no pacing fixes a hard block.
  // 2026-12-09: novelping.com is the same burst pattern — 16 concurrent
  // chapter fetches all came back empty (29–34 s each through the proxy
  // retry cascade) while sequential fetches return full prose. Take Me
  // Away, Dark Lord! failed twice (33–43% of chapters failed, anti-bot
  // rule tripped) while small books slipped through with 0 failures.
  // So novelping gets the gentle pool too.
  // 2026-12-09: shanghaifantasy.com is worse — it walls the shared proxy
  // IPs with a Turnstile rate-limit page ("You're browsing very quickly")
  // once the request rate gets high, and pool 2 was still fast enough to
  // trip it (3 jobs failed 2026-12-09, 71 chapters). So it goes fully
  // sequential (pool 1) plus the 2000 ms HOST_THROTTLE gap. trxs.cc
  // failed 25/25 at pool 16 the same day, so it joins the gentle pool.
  const isNoveli = /noveli\.to/i.test(list[0]?.url || "");
  // Firecrawl session hosts fetch through one paced browser session, so
  // they run solo like ShanghaiFantasy (its session queue also serializes).
  const solo = /shanghaifantasy\.com|fanfiction\.net|trxs\.cc|fanmtl\.com|fannovel\.com|fannovels\.com|fansmtl\.com|novelcool\.com/i.test(list[0]?.url || "");
  // novelnice.com joins the gentle pool (2026-12-20): at full
  // concurrency its Cloudflare wall trips after ~50 chapter fetches
  // and the job dies mid-book; batches of 25 with pauses between jobs
  // converted cleanly, so 2-at-a-time stays under the burst limit.
  const gentle = /snowytranslations\.com|novelping\.com|trxs\.cc|czbooks\.net|mydramanovel\.com|mochistar\.org|novelnice\.com/i.test(list[0]?.url || "");
  const poolSize = isNoveli ? 4 : solo ? 1 : gentle ? 2 : CONCURRENCY;

  // Bot-wall pause (2026-12-09): sites like shanghaifantasy.com wall the
  // shared proxy IPs with a Turnstile/Cloudflare check when the request
  // rate gets high — but the wall clears in a minute or two (observed:
  // 429 at 22:07 UTC, clean 200s by 22:10). A chapter fetch that hits a
  // recognised wall throws a `blocked` error, and counting those as
  // failures kills the job after 10 in a row even though the book would
  // succeed a minute later (a 10-chapter pool-1 job died exactly this
  // way on v176). So when a chapter hits a wall, pause the job (60 s)
  // and retry it instead of failing it. The pause budget is job-wide
  // (3 pauses ≈ 3 min max); once spent, a walled chapter counts as a
  // normal failure and the anti-bot rule can kill the job honestly
  // (e.g. fanfiction.net, hard-blocked, never clears). touch() before
  // and after each pause keeps the 5-min idle watchdog happy.
  let wallPauses = 0;
  const WALL_PAUSE_LIMIT = 3;
  const WALL_PAUSE_MS = 60000;
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  // One shared pause gate per job: concurrent walled chapters wait on
  // the same sleep instead of each burning budget, and the sleep
  // happens OUTSIDE chapterPool so global fetch slots stay free.
  let wallGate = null;
  const waitOutWall = async () => {
    if (wallGate) return wallGate;
    if (wallPauses >= WALL_PAUSE_LIMIT) return false;
    wallPauses++;
    job.phase = "Waiting out a bot check — retrying shortly";
    touch();
    wallGate = sleepMs(WALL_PAUSE_MS).then(() => {
      wallGate = null;
      job.phase = `Downloading ${list.length} chapters`;
      touch();
      return true;
    });
    return wallGate;
  };
  const fetchOnce = (c) => isMainUrl(c.url)
    ? fetchWholePage(c.url)
    : fetchChapterContent(c.url, selector || detectedSelector);

  const results = await mapPool(list, poolSize, async (c, i) => {

    if (stopped() || antiBotBlocked || tooManyFailures || bookGone) return null;
    try {
      const file = path.join(chapterDir, `${i}.xhtml`);
      // A previous run of this same job (e.g. resumed after a restart) may
      // already have downloaded this chapter — reuse the spooled file
      // instead of downloading it again.
      if (await spoolIsComplete(file)) {
        job.completed++;
        noteContent();
        touch();
        checkFailureRate();
        return { title: c.title || `Chapter ${i + 1}`, file };
      }
      let content = null;
      for (;;) {
        try {
          content = await chapterPool.run(async () => {
            if (stopped() || antiBotBlocked || tooManyFailures || bookGone) return null;
            return fetchOnce(c);
          });
          break;
        } catch (e) {
          if (e?.blocked && !stopped() && await waitOutWall()) continue;
          throw e;
        }
      }
      const saved = await (async () => {
        if (content == null || stopped() || antiBotBlocked || tooManyFailures || bookGone) return false;
        if (!textOf(content)) {
          noteEmpty();
          return false;
        }
        noteContent();
        await writeChapterFile(file, { title: c.title || `Chapter ${i + 1}`, content });
        return true;
      })();
      if (!saved || stopped() || antiBotBlocked || tooManyFailures || bookGone) {
        // An empty chapter produced no text — count it as failed. (A
        // stop/cancel is not a failure, so it is not counted.)
        if (!saved && !stopped()) {
          job.failed++;
          job.completed++;
          touch();
          checkFailureRate();
        }
        return null;
      }
      job.completed++;
      touch();
      checkFailureRate();
      return { title: c.title || `Chapter ${i + 1}`, file };
    } catch (e) {
      if (stopped()) return null;
      if (e?.status === 404) noteNotFound();
      else if (e?.blocked || e?.premiumSite) noteEmpty();
      // transient network errors do not feed the anti-bot streak
      job.failed++;
      job.completed++;
      touch();
      checkFailureRate();
      return null;
    }
  });

  // The book vanished mid-job: 10 chapters in a row answered HTTP 404.
  // Say so plainly instead of blaming anti-bot protection.
  if (bookGone) {
    throw new Error("Chapters not found on the site (HTTP 404) — the book may have been removed. Stopping this job.");
  }

  // The site blocked the server: 10 chapters in a row with no readable
  // text. Fail the job at once with a clear message instead of letting it
  // grind through the rest of the book and fail every chapter.
  if (antiBotBlocked) {
    throw new Error("This site is protected by anti-bot protection — its chapters could not be downloaded from the server.");
  }

  // Too many chapters failed: the book is not going to convert. Stop the
  // job early instead of grinding through the rest of the chapters.
  if (tooManyFailures) {
    throw new Error(`Too many chapters failed to download (${job.failed} of ${job.completed} so far) — stopping this job.`);
  }

  if (stopped()) return job.cancelled ? finishCancelled(job) : undefined;

  // Retry pass (2026-11-27): the main pass can leave chapters failed
  // (rate limits, timeouts, transient blocks) and the EPUB then ships
  // with those chapters missing. After the whole book is fetched, give
  // every failed chapter ONE more try, in its original position. A
  // chapter that succeeds on retry is slotted back into results[i], so
  // the EPUB packs it in the right place (results keeps list order, and
  // buildEpub follows the array order for spine, NCX and file names).
  // A chapter that fails again stays failed — no third attempt. This
  // pass never trips the anti-bot or failure-rate rules (they already
  // had their say on the main pass) and never touches their counters.
  const failedIndices = [];
  results.forEach((r, i) => { if (!r) failedIndices.push(i); });
  if (failedIndices.length && !stopped()) {
    job.phase = `Retrying ${failedIndices.length} failed chapter${failedIndices.length === 1 ? "" : "s"}`;
    touch();
    const retried = await mapPool(failedIndices, poolSize, async (i) => {
      if (stopped()) return null;
      const c = list[i];
      const file = path.join(chapterDir, `${i}.xhtml`);
      try {
        if (await spoolIsComplete(file)) {
          return { title: c.title || `Chapter ${i + 1}`, file };
        }
        const saved = await chapterPool.run(async () => {
          if (stopped()) return false;
          const content = isMainUrl(c.url)
            ? await fetchWholePage(c.url)
            : await fetchChapterContent(c.url, selector || detectedSelector);
          if (stopped()) return false;
          if (!textOf(content)) return false;
          await writeChapterFile(file, { title: c.title || `Chapter ${i + 1}`, content });
          return true;
        });
        if (!saved || stopped()) return null;
        return { title: c.title || `Chapter ${i + 1}`, file };
      } catch {
        return null;
      }
    });
    let recovered = 0;
    retried.forEach((r, k) => {
      if (r) {
        results[failedIndices[k]] = r;
        recovered++;
      }
    });
    if (recovered) {
      job.failed = Math.max(0, job.failed - recovered);
      job.phase = `Recovered ${recovered} of ${failedIndices.length} failed chapters`;
      touch();
    }
  }

  if (stopped()) return job.cancelled ? finishCancelled(job) : undefined;

  const chapters = results.filter(Boolean);
  if (!chapters.length) throw new Error("All chapters failed to download");

  job.phase = "Packing EPUB";
  touch();

  const file = path.join(OUT_DIR, `${job.id}.epub`);
  const packHeartbeat = setInterval(() => { job.lastProgressAt = Date.now(); }, 60_000);
  try {
    await packingPool.run(async () => {
      if (stopped()) return;
      touch();
      await buildEpub(chapters, metadata, options, file);
    });
  } catch (e) {
    await fs.promises.unlink(file).catch(() => {});
    throw e;
  } finally {
    clearInterval(packHeartbeat);
  }
  if (stopped()) {
    await fs.promises.unlink(file).catch(() => {});
    return job.cancelled ? finishCancelled(job) : undefined;
  }

  job.file = file;
  job.size = (await fs.promises.stat(file)).size;

  if (stopped()) {
    await fs.promises.unlink(file).catch(() => {});
    return job.cancelled ? finishCancelled(job) : undefined;
  }

  // Mark done immediately so the user gets their download without waiting
  // on the library copy (which can stall on the HF 128/hour commit cap).
  job.status = "done";
  job.phase = "Ready to download";
  job.updatedAt = Date.now();
  writeLocalJobState(job);
  const doneJob = { ...job };

  // Best-effort copy to the shared Hugging Face library (never fails the job).
  // One HF commit carries BOTH the EPUB and the finished job state, instead
  // of two separate commits (uploadToLibrary + saveJobState) — a finished
  // book used to cost ~3 commits (create state, EPUB, done state), now ~2,
  // which is what keeps the 128/hour cap from tripping during a burst,
  // while the library stays instant (no batching delay). Runs in the
  // background: the LFS upload uses the upload pool, but the commit (and
  // its 429 retry wait) does NOT hold the pool, so a slow retry never
  // blocks other books or this job's download. The link is attached to
  // the (already done) job a few seconds after done in the common case.
  if (libraryEnabled()) {
    job.libraryStatus = "uploading";
    uploadPool.run(() => fs.promises.readFile(file))
      .then((buffer) => {
        const spec = jobSpecs.get(job.id) || null;
        return uploadToLibraryWithJobState(
          buffer,
          job.filename,
          { title: metadata.title, author: metadata.author, source: tocUrl },
          doneJob,
          spec,
          uploadPool.run
        );
      })
      .then((up) => {
        job.libraryUrl = up.url;
        job.libraryPageUrl = up.pageUrl;
        job.libraryStatus = "saved";
      })
      .catch((e) => {
        console.error("Library upload failed:", e);
        job.libraryStatus = "failed";
        job.libraryError = e.message;
      });
  }

}

function finishCancelled(job) {
  job.status = "cancelled";
  job.phase = "Cancelled";
  job.updatedAt = Date.now();
  persistJob(job, true);
}

/**
 * Restores jobs written to disk before the last restart. Finished jobs stay
 * downloadable (when the file survived); anything that was mid-flight is
 * started again from the saved request, so no conversion is lost.
 */
/** Restore a single persisted job (local file or durable HF copy): a
 * finished job stays as-is so its download survives; a cancelled/error
 * job stays as-is; anything else that was queued/running is re-queued
 * and runs again from scratch (the spooled chapters live on the
 * ephemeral dyno disk, so a restart always re-downloads them). */
/**
 * Ask each peer backend whether it already knows a job. A peer that
 * answers 200 knows the job (queued, running, or already finished) and
 * owns it — this backend must not resume it. A peer that answers 404
 * never had it, and an unreachable peer may be down, so in both cases
 * the job is free to resume here (fail open: a down peer must not
 * strand a job forever).
 */
async function peerOwnsJob(jobId) {
  if (!PEER_BACKENDS.length) return false;
  const checks = PEER_BACKENDS.map(async (base) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const res = await fetch(`${base}/api/jobs/${jobId}`, { signal: ctrl.signal });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  });
  const results = await Promise.all(checks);
  return results.some(Boolean);
}

const restoringJobs = new Set();
async function restoreOneJob(job, spec) {
  if (!job?.id) return;
  if (jobs.has(job.id) || restoringJobs.has(job.id)) return;
  restoringJobs.add(job.id);
  try {
    return await restoreOneJobInner(job, spec);
  } finally {
    restoringJobs.delete(job.id);
  }
}
async function restoreOneJobInner(job, spec) {
  const ttl = job.kind === "raw" ? RAW_JOB_TTL_MS : JOB_TTL_MS;
  if (Date.now() - (job.updatedAt || 0) > ttl) {
    forgetJob(job.id);
    return;
  }
  // A finished job (including a raw done_with_errors job) stays finished
  // across restarts and is NEVER converted again. Its EPUB lives under
  // os.tmpdir(), which the host wipes on every restart/deploy, so
  // requiring the file to still exist re-queued every completed job and
  // spiked active jobs after each restart. The download simply becomes
  // unavailable once the file is gone; the user can re-submit the book
  // if they want a fresh copy.
  if (job.status === "done" || job.status === "done_with_errors") {
    jobs.set(job.id, job);
    if (spec) jobSpecs.set(job.id, spec);
    return;
  }
  if (job.status === "cancelled" || job.status === "error" || !spec) {
    jobs.set(job.id, job);
    return;
  }
  // A job that already failed must never be tried again on restart, even
  // if its saved state is stale (e.g. the error save to the durable store
  // was lost, so the file still says "running"). A recorded error message,
  // or a failure rate already past the auto-close line, means it failed.
  if (
    (typeof job.error === "string" && job.error.trim()) ||
    (job.completed >= 20 && job.failed / Math.max(job.completed, 1) > 0.8)
  ) {
    job.status = "error";
    if (typeof job.error !== "string" || !job.error.trim()) {
      job.error = `Too many chapters failed to download (${job.failed} of ${job.completed} so far) — stopping this job.`;
    }
    job.updatedAt = Date.now();
    jobs.set(job.id, job);
    return;
  }
  // Some sites block chapter content from datacenter IPs entirely (AO3 and
  // Royal Road: TOC loads, but every chapter fetch is blocked). Resuming
  // such a job on restart re-downloads the blocked pages and blew the heap
  // (OOM crash loop, 20 Nov 2026). Fail it honestly instead of retrying.
  const u = String(spec?.tocUrl || spec?.url || "");
  if (/archiveofourown\.org|royalroad\.com/i.test(u)) {
    job.status = "error";
    job.error = "This site blocks chapter downloads from the server — its chapters could not be downloaded from the server.";
    job.updatedAt = Date.now();
    jobs.set(job.id, job);
    return;
  }
  // A queued/running job that never processed a chapter and whose saved
  // state is old is stale — its creation-time save was never followed by
  // a progress save (e.g. the save was lost to the HF commit rate
  // limit), so the durable copy still says "queued" with 0 completed
  // even though the book is long done or abandoned. Resuming it
  // re-converts from chapter 0, and resuming many such jobs at once blew
  // the heap (OOM crash loop, 24 Nov 2026). Fail it honestly instead of
  // retrying. A genuinely fresh queued job (created minutes before the
  // restart) still resumes.
  if (
    (job.status === "queued" || job.status === "running") &&
    !job.completed &&
    Date.now() - (job.updatedAt || 0) > 60 * 60 * 1000
  ) {
    job.status = "error";
    job.error = "This job was interrupted before it made progress and its saved state is stale — please submit the book again.";
    job.updatedAt = Date.now();
    jobs.set(job.id, job);
    return;
  }
  // Another backend may already be running this job: on 26 Nov 2026 a
  // Northflank restart resumed a job Heroku was still converting, so the
  // same book converted twice at once. Ask the peers first — if one of
  // them already has the job, leave it entirely to that backend.
  if (await peerOwnsJob(job.id)) {
    console.log(`[jobs] skipping resume of ${job.id} (${job.title}) — already owned by a peer backend`);
    return;
  }
  // Was queued/running (or the packed file is gone) — run it again.
  job.status = "queued";
  job.phase = "Resuming after server restart";
  job.completed = 0;
  job.failed = 0;
  job.file = null;
  job.cancelled = false;
  job.stopped = false;
  job.error = null;
  job.updatedAt = Date.now();
  jobs.set(job.id, job);
  jobSpecs.set(job.id, spec);
  startJob(job, spec);
  console.log(`[jobs] resumed ${job.id} (${job.title})`);
}

function restoreJobs() {
  let files = [];
  try {
    files = fs.readdirSync(STATE_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    return;
  }
  for (const f of files) {
    try {
      const { job, spec } = JSON.parse(fs.readFileSync(path.join(STATE_DIR, f), "utf8"));
      restoreOneJob(job, spec).catch((e) =>
        console.error(`[jobs] restore failed for ${job?.id}:`, e)
      );
    } catch {
      /* skip corrupt state file */
    }
  }
}

/** Restore jobs whose state survived only in the HF dataset (the local
 * STATE_DIR is wiped on a Heroku restart). Runs after the local restore;
 * skips jobs the local restore already picked up. Fire-and-forget at
 * startup — a slow or unavailable HF must never delay the server. */
async function restoreRemoteJobs() {
  if (!libraryEnabled()) return;
  let states = [];
  try {
    states = await listJobStates();
  } catch (e) {
    console.log(`[jobs] remote restore skipped: ${e.message}`);
    return;
  }
  for (const { job, spec } of states) {
    try {
      if (!job?.id || jobs.has(job.id)) continue;
      await restoreOneJob(job, spec);
    } catch {
      /* skip a bad remote state entry */
    }
  }
}

// Job list for the Admin Panel: every job this backend holds, newest
// first, capped at 200. Each entry carries the source link (tocUrl) and
// the submitter's visitor id (uid) so the panel can show who submitted
// it, where it came from and how it ended.
app.get("/api/jobs", async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  const all = [...jobs.values()]
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 200);
  res.json({ count: all.length, jobs: all.map(publicJob), telemetryTotals });
});

app.get("/api/jobs/:id", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "job not found" });
  res.json(publicJob(job));
});

app.post("/api/jobs/:id/cancel", express.json(), async (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "job not found" });
  const uid = String(req.body?.uid || req.query.uid || "");
  if (!(await isAdminAsync(req)) && job.uid && uid !== job.uid) {
    return res.status(403).json({ error: "not your job" });
  }
  if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
    return res.json(publicJob(job));
  }
  job.cancelled = true;
  finishCancelled(job);
  res.json(publicJob(job));
});

app.get("/api/jobs/:id/download", (req, res) => {
  const job = jobs.get(req.params.id);
  // Raw jobs also download when done_with_errors: the EPUB exists
  // (translated chapters + a notes page for the failed ones) and
  // refusing it would hide a usable book. Main jobs keep the
  // strict "done" rule.
  const downloadable =
    job && job.file && (job.status === "done" || (job.kind === "raw" && job.status === "done_with_errors"));
  if (!downloadable) {
    return res.status(404).json({ error: "epub not ready" });
  }
  sendEpub(res, job.file, job.filename);
});

// ---- /raw: direct-to-HF architecture (2026-11-01) ----------------
// The /raw frontend now talks to the Translate Me Space DIRECTLY
// for search, TOC, jobs, progress and EPUB downloads — the Space
// is the translation backend, separate from this server. The ONLY
// /raw call that still comes here is the library save below: it
// needs the library token, which must never reach the browser or
// the public Space. Everything that used to live here (proxy
// routes, job tracking, parser fallback, one-job guard, library
// suggestions) was removed when the frontend went direct.
const SPACE_ORIGIN = (process.env.TRANSLATE_SPACE_URL ||
  "https://learningtrade-translate-me.hf.space").replace(/\/$/, "");

// Library saves are idempotent per Space job: the browser and the
// server-side tracker below may both try, but a book is uploaded once.
const rawSaves = new Map(); // key -> Promise<{libraryUrl, libraryPageUrl, path}>
const RAW_SAVE_MAX = 500;

async function saveSpaceEpub(spaceFileUrl, title) {
  const u = new URL(spaceFileUrl);
  // SSRF guard: only the Translate Me Space may be fetched here.
  if (u.protocol !== "https:" || `${u.protocol}//${u.host}` !== SPACE_ORIGIN) {
    const err = new Error("spaceFileUrl must point at the Translate Me Space");
    err.status = 400;
    throw err;
  }
  const r = await fetch(spaceFileUrl, { signal: AbortSignal.timeout(300_000) });
  if (!r.ok) throw Object.assign(new Error(`Space EPUB download failed (${r.status})`), { status: 502 });
  const buffer = Buffer.from(await r.arrayBuffer());
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b || buffer[2] !== 0x03 || buffer[3] !== 0x04) {
    throw Object.assign(new Error("spaceFileUrl did not return an EPUB file"), { status: 400 });
  }
  // Name the library copy by the EPUB's own title — the title the
  // Space queue and the EPUB itself carry — not the title the
  // browser stored when the job started. The start-time title is
  // the raw translated page title and can be a different
  // translation of the same book (e.g. "The Sentiments of a Young
  // Girl Are Always Poetry..." vs "A Girl's Feelings Are Always
  // Poetic..."), which made the file unfindable by title lookup.
  // Falls back to the passed title when the EPUB carries none, so
  // a save never fails over this. Covers both callers (the browser
  // library-save endpoint and the server-side tracker) — they both
  // funnel through here.
  const epubTitleText = await epubTitle(buffer);
  const finalTitle = (epubTitleText || title || "book").trim() || "book";
  const filename = `${sanitizeFilename(finalTitle)}.epub`;
  const up = await uploadToLibrary(buffer, filename, { title: finalTitle });
  return { libraryUrl: up.url, libraryPageUrl: up.pageUrl, path: up.path };
}

function saveOnce(key, fn) {
  if (rawSaves.has(key)) return rawSaves.get(key);
  const p = fn().catch((e) => {
    rawSaves.delete(key); // allow a retry after a failure
    throw e;
  });
  rawSaves.set(key, p);
  if (rawSaves.size > RAW_SAVE_MAX) rawSaves.delete(rawSaves.keys().next().value);
  return p;
}

function spaceJobKeyFromUrl(url) {
  const m = String(url).match(/([0-9a-f]{8,})\.epub/i);
  return m ? `job:${m[1]}` : `url:${url}`;
}

app.post("/api/raw/library-save", async (req, res) => {
  try {
    const body = req.body || {};
    const spaceFileUrl = String(body.spaceFileUrl || "").trim();
    const title = String(body.title || "book").trim();
    if (!spaceFileUrl) return res.status(400).json({ error: "spaceFileUrl required" });
    try {
      new URL(spaceFileUrl);
    } catch {
      return res.status(400).json({ error: "spaceFileUrl is not a URL" });
    }
    const key = body.spaceJobId ? `job:${String(body.spaceJobId)}` : spaceJobKeyFromUrl(spaceFileUrl);
    const out = await saveOnce(key, () => saveSpaceEpub(spaceFileUrl, title));
    res.json(out);
  } catch (e) {
    // uploadToLibrary's own errors (not configured, too small,
    // too large) are honest answers, displayed as-is by the UI.
    res.status(e.status || 500).json({ error: e.message });
  }
});

// ---- Server-side tracker: the browser registers each Space job
// here when it starts, and this server follows it to completion
// and saves the EPUB to the Community Library — so finished
// translations reach the library even if the visitor closed the tab.
let spaceFnMap = null;
async function spaceCall(apiName, data, timeoutMs = 120_000) {
  if (!spaceFnMap) {
    const cfg = await (await fetch(`${SPACE_ORIGIN}/config`, { signal: AbortSignal.timeout(30_000) })).json();
    spaceFnMap = {};
    (cfg.dependencies || []).forEach((d, i) => d?.api_name && (spaceFnMap[d.api_name] = i));
  }
  const fnIndex = spaceFnMap[apiName];
  if (fnIndex === undefined) {
    spaceFnMap = null;
    throw new Error(`Space has no function ${apiName}`);
  }
  const session = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const join = await fetch(`${SPACE_ORIGIN}/gradio_api/queue/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data, fn_index: fnIndex, session_hash: session }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!join.ok) throw new Error(`Space join ${join.status}`);
  const r = await fetch(`${SPACE_ORIGIN}/gradio_api/queue/data?session_hash=${session}`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await r.text();
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    let msg;
    try { msg = JSON.parse(line.slice(5).trim()); } catch { continue; }
    if (msg.msg === "process_completed") {
      if (msg.success === false) throw new Error(msg.output?.error || "Space call failed");
      return msg.output?.data || [];
    }
  }
  throw new Error(`Space ${apiName} ended without a result`);
}

const rawTracked = new Map(); // spaceJobId -> {title, since}
const RAW_TRACK_MAX_MS = 24 * 3600_000;

async function pollRawJob(id) {
  const t = rawTracked.get(id);
  if (!t) return;
  if (Date.now() - t.since > RAW_TRACK_MAX_MS) return rawTracked.delete(id);
  try {
    const outs = await spaceCall("book_check_progress", [id], 60_000);
    const txt = String(outs[0] || "");
    const status = (txt.match(/Status:\s*([A-Za-z_]+)/) || [])[1] || "";
    if (/^(failed|stopped)$/.test(status) || /Job not found/.test(txt)) return rawTracked.delete(id);
    if (/^done/.test(status)) {
      const ep = await spaceCall("book_get_epub", [id], 120_000);
      const f = ep[0] || {};
      let url = f.url || f.path;
      if (url && !/^https?:/i.test(url)) url = `${SPACE_ORIGIN}${url.startsWith("/") ? "" : "/"}${url}`;
      if (url) {
        await saveOnce(`job:${id}`, () => saveSpaceEpub(url, t.title));
        console.log(`[raw] saved ${id} to library: ${t.title}`);
      }
      return rawTracked.delete(id);
    }
  } catch (e) {
    console.warn(`[raw] track ${id}: ${e.message}`);
    // Library refusals (too small / too large / not configured)
    // are final answers; stop retrying them.
    if (/too small|too large|not configured|did not return an EPUB/i.test(e.message)) rawTracked.delete(id);
  }
}

setInterval(() => {
  for (const id of rawTracked.keys()) pollRawJob(id);
}, 30_000).unref();

app.post("/api/raw/track", (req, res) => {
  const id = String(req.body?.spaceJobId || "").trim();
  const title = String(req.body?.title || "book").trim().slice(0, 300);
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) return res.status(400).json({ error: "spaceJobId required" });
  if (rawTracked.size > 500) return res.status(429).json({ error: "too many tracked jobs" });
  const prev = rawTracked.get(id);
  rawTracked.set(id, { title: title || prev?.title || "book", since: prev?.since || Date.now() });
  res.json({ tracked: true });
});

restoreJobs();
// Durable restore: pick up jobs whose state survived only in the HF
// dataset (local state is wiped on a Heroku restart). Async and
// fire-and-forget — the server starts listening regardless.
restoreRemoteJobs().catch(() => {});

app.listen(PORT, () => console.log(`link-to-epub server listening on ${PORT}`));
startLibraryIndex();
