// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { getJson } from "../fetch/http.js";

export async function bodySkynovels(url) {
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

// --- SkyNovels (skynovels.net, Spanish, API-only) ---
// The site is an Angular SPA whose HTML pages time out from datacenter
// IPs, so everything goes through https://api.skynovels.net/api.
// Novel page: https://www.skynovels.net/novelas/<id>/<nvl_name>.
// TOC: GET /api/novel-chapters/<id> returns {novel: [{chapters: [...]}]};
// chapter objects carry chp_number, chp_name, chp_status, id, isVip.
// Chapters are fetched by id via /api/chapters/<id> (see bodySkynovels),
// so TOC entry URLs are API chapter URLs. Verified live 2026-12-06:
// novel 935 = 13 chapters, ch 1 = 23,400 chars of Spanish prose.
export async function tocSkynovels(url) {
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
    const num = parseFloat(c.chp_number); // 0 is a prologue
    const id = c.id;
    if (Number.isNaN(num) || !id) continue;
    out.push({
      url: `https://api.skynovels.net/api/chapters/${id}`,
      title: `Capítulo ${num}`,
    });
  }
  if (!out.length) throw new Error("SkyNovels: no chapters found");
  return out;
}
