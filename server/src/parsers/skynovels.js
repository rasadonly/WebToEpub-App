// SkyNovels (skynovels.net, Spanish, API-only).
// The old /api/ endpoints were retired (410 APP_UPDATE_REQUIRED, seen
// 29 Dec 2026: three jobs listed 52 chapters then every chapter failed).
// Current API: GET /v1/novels/<id>/chapters lists chapters (id, number,
// is_vip, min_tier, early_access_until); GET /v1/chapters/<id> carries
// the text in `content` — unless the site's online seal withholds it
// (`content: null, withheld: "seal_required"`, a Turnstile proof the
// server cannot give).
//
// Verified live 2 Jan 2027 from this VM: the chapter list (677 chapters,
// novel 112; 482, novel 51) and catalogue search answer direct in
// ~0.4–1.2 s, but chapter 41309 returns content:null /
// withheld:"seal_required" with Origin/Referer and a mobile UA alike,
// and a later chapter probe answered a bare 403 {"message":"Forbidden"}.
// /feed is 404 (no RSS route); the sitemap lists pages, not prose. So
// there is no API/RSS/mobile route to chapter text while the seal is on:
// fail at the TOC, fast and honestly, instead of listing chapters that
// all die — and instead of the old getJson() ladder, whose route sweeps
// turned that answer into a ~11 s generic wall error in production
// (step0 retest, 2 Jan 2027). Two bounded routes (direct, then our CF
// Worker proxy for a second egress) share a 12 s budget; if the seal
// ever lifts, the same code returns real text with no change.
import { guardedFetch } from "../fetch/guard.js";
import { DEFAULT_HEADERS } from "../fetch/http.js";

const API = "https://api.skynovels.net/v1";
const ROUTE_TIMEOUT_MS = 6_000;
const CF_WORKER = "https://epub-cors-proxy.telegram-cf-proxy.workers.dev/api/proxy?url=";

function blockedError(message) {
  return Object.assign(new Error(message), { blocked: true, chapterRouteBounded: true });
}

const SEAL_MESSAGE =
  "SkyNovels is protected by anti-bot protection (a browser check on every chapter) — its chapters could not be downloaded from the server. Please try another site for this book.";

/** One API call, bounded: direct, then the CF Worker proxy. */
async function apiJson(path) {
  const url = `${API}${path}`;
  let lastErr = null;
  for (const route of [url, CF_WORKER + encodeURIComponent(url)]) {
    try {
      const r = await guardedFetch(route, {
        headers: { ...DEFAULT_HEADERS, Accept: "application/json" },
        signal: AbortSignal.timeout(ROUTE_TIMEOUT_MS),
      });
      if (r.status === 404) {
        throw Object.assign(new Error("SkyNovels: not found (HTTP 404)"), { status: 404 });
      }
      if (r.status === 401 || r.status === 403 || r.status === 429) {
        // The seal escalates to a bare 403 after chapter probes; either
        // way this egress cannot read the API right now.
        lastErr = blockedError(SEAL_MESSAGE);
        continue;
      }
      if (!r.ok) {
        lastErr = new Error(`SkyNovels API answered HTTP ${r.status}`);
        continue;
      }
      return await r.json();
    } catch (e) {
      if (e?.status === 404) throw e;
      lastErr = e?.name === "TimeoutError" || e?.name === "AbortError"
        ? new Error("SkyNovels API did not answer in time")
        : e;
    }
  }
  throw lastErr || new Error("SkyNovels API could not be reached");
}

function isFree(c) {
  if (!c || c.locked || c.is_vip || c.is_premium || c.premium) return false;
  if (c.min_tier && c.min_tier !== "none") return false;
  const until = Date.parse(c.early_access_until || "");
  if (Number.isFinite(until) && until > Date.now()) return false;
  return true;
}

export async function bodySkynovels(url) {
  const m = String(url).match(/chapters\/(\d+)/);
  if (!m) return "";
  const ch = await apiJson(`/chapters/${m[1]}`);
  // Premium exclusion first: a locked/VIP chapter is not prose, even if
  // the API ever ships a teaser in `content`.
  if (ch?.locked || !isFree(ch || {})) return "";
  if (ch?.withheld || !String(ch?.content || "").trim()) {
    throw blockedError(SEAL_MESSAGE);
  }
  return String(ch.content).trim();
}

async function novelIdFromUrl(url) {
  const s = String(url);
  const idMatch = s.match(/\/novelas\/(\d+)(?:\/|$)/);
  if (idMatch) return idMatch[1];
  // A chapter API address still names its novel.
  const chapterMatch = s.match(/\/chapters\/(\d+)(?:[/?#]|$)/);
  if (chapterMatch) {
    const ch = await apiJson(`/chapters/${chapterMatch[1]}`);
    if (ch?.novel?.id) return String(ch.novel.id);
    throw new Error("SkyNovels: that chapter address does not name its novel");
  }
  const slugMatch = s.match(/\/([a-z0-9][a-z0-9-]*)\/?(?:[?#]|$)/i);
  if (!slugMatch) {
    throw Object.assign(
      new Error("SkyNovels: paste a book page address (it carries the novel id), not the home page"),
      { restricted: true }
    );
  }
  const slug = slugMatch[1].toLowerCase();
  const data = await apiJson(`/novels?q=${encodeURIComponent(slug.replace(/-/g, " "))}&limit=10`);
  const hit = (data?.items || []).find((n) => String(n.slug || "").toLowerCase() === slug);
  if (!hit) throw new Error("SkyNovels: novel not found for slug " + slug);
  return String(hit.id);
}

export async function tocSkynovels(url) {
  const novelId = await novelIdFromUrl(url);
  const chapters = await apiJson(`/novels/${novelId}/chapters`);
  const out = [];
  const seen = new Set();
  const sorted = [...(Array.isArray(chapters) ? chapters : [])]
    .sort((a, b) => (a.number || 0) - (b.number || 0) || (a.id || 0) - (b.id || 0));
  for (const c of sorted) {
    if (!isFree(c)) continue; // VIP / tier / early-access chapters stay out
    const num = parseFloat(c.number); // 0 is a prologue
    if (Number.isNaN(num) || !c.id || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push({ url: `${API}/chapters/${c.id}`, title: c.title || `Capítulo ${num}` });
  }
  if (!out.length) {
    throw Object.assign(
      new Error("SkyNovels: no free chapters found for this book (they may all be premium)"),
      { restricted: true }
    );
  }
  // Probe the first chapter: if the seal withholds its text, every
  // chapter will fail the same way — say so now, honestly, and fast.
  await bodySkynovels(out[0].url);
  return out;
}

const normalize = (s) => String(s || "")
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/**
 * Catalogue search via the same JSON API (verified live 2 Jan 2027:
 * "maldito renacer" returns novel 112 with 677 chapters). The API's
 * fuzzy matcher answers nonsense with one spurious hit ("zzzzqqqqxxxx"
 * returned an unrelated novel), so a hit only counts when every query
 * word appears in its title / alternative titles / slug — nonsense
 * then returns [], as a search should.
 */
export async function searchSkynovels(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const words = normalize(q).split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  if (!words.length) return [];
  const cap = Math.min(Math.max(Number(limit) || 10, 1), 20);
  const data = await apiJson(`/novels?q=${encodeURIComponent(q)}&limit=20`);
  const out = [];
  for (const n of data?.items || []) {
    if (!n?.id || !n?.slug || !n?.title) continue;
    const haystack = normalize(`${n.title} ${n.alternative_titles || ""} ${n.slug.replace(/-/g, " ")}`);
    if (!words.every((w) => haystack.includes(w))) continue;
    out.push({
      title: `${n.title} (Spanish)`,
      url: `https://www.skynovels.net/novelas/${n.id}/${n.slug}`,
      chapters: Number(n.chapters_count) || 0,
      author: n.writer || "",
      language: "Spanish",
      source: "",
    });
    if (out.length >= cap) break;
  }
  return out;
}
