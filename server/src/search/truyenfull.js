// truyenfull catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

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
