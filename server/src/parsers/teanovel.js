// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { getJson } from "../fetch/http.js";

// --- Teanovel (teanovel.com): book pages embed only the latest chapter;
// the full list is a first-party JSON endpoint keyed by the book slug.
export async function tocTeanovel(startUrl) {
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
