// SkyNovels (skynovels.net, Spanish, API-only).
// The old /api/ endpoints were retired (410 APP_UPDATE_REQUIRED, seen
// 29 Dec 2026: three jobs listed 52 chapters then every chapter failed).
// Current API: GET /v1/novels/<id>/chapters lists chapters (id, number,
// is_vip, min_tier, early_access_until); GET /v1/chapters/<id> carries
// the text in `content` — unless the site's online seal withholds it
// (`content: null, withheld: "seal_required"`, a Turnstile proof the
// server cannot give). When the seal is on, fail at the TOC with an
// honest anti-bot error instead of listing chapters that all die.
import { getJson } from "../fetch/http.js";

const API = "https://api.skynovels.net/v1";

function isFree(c) {
  if (c.is_vip) return false;
  if (c.min_tier && c.min_tier !== "none") return false;
  const until = Date.parse(c.early_access_until || "");
  if (Number.isFinite(until) && until > Date.now()) return false;
  return true;
}

export async function bodySkynovels(url) {
  const m = String(url).match(/chapters\/(\d+)/);
  if (!m) return "";
  const ch = await getJson(`${API}/chapters/${m[1]}`, 15000);
  if (ch?.locked || !isFree(ch || {})) return "";
  if (ch?.withheld) {
    throw new Error("This site is protected by anti-bot protection — its chapters could not be downloaded from the server.");
  }
  return String(ch?.content || "").trim();
}

export async function tocSkynovels(url) {
  let novelId = null;
  const idMatch = String(url).match(/\/novelas\/(\d+)(?:\/|$)/) || String(url).match(/\/(\d+)(?:\/|$)/);
  if (idMatch) {
    novelId = idMatch[1];
  } else {
    const slugMatch = String(url).match(/\/([a-z0-9][a-z0-9\-]*)\/?(?:[?#]|$)/i);
    if (!slugMatch) throw new Error("SkyNovels: no novel id in URL");
    const slug = slugMatch[1];
    const data = await getJson(
      `${API}/novels?q=${encodeURIComponent(slug.replace(/-/g, " "))}&limit=10`,
      12000
    );
    const hit = (data?.items || []).find((n) => n.slug === slug);
    if (!hit) throw new Error("SkyNovels: novel not found for slug " + slug);
    novelId = String(hit.id);
  }
  const chapters = await getJson(`${API}/novels/${novelId}/chapters`, 15000);
  const out = [];
  for (const c of [...(Array.isArray(chapters) ? chapters : [])].sort((a, b) => (a.number || 0) - (b.number || 0))) {
    if (!isFree(c)) continue;
    const num = parseFloat(c.number); // 0 is a prologue
    if (Number.isNaN(num) || !c.id) continue;
    out.push({ url: `${API}/chapters/${c.id}`, title: c.title || `Capítulo ${num}` });
  }
  if (!out.length) throw new Error("SkyNovels: no chapters found");
  // Probe the first chapter: if the seal withholds its text, every
  // chapter will fail the same way — say so now, honestly.
  await bodySkynovels(out[0].url);
  return out;
}
