// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { linksFrom } from "../fetch/generic.js";
import { getJson, getText } from "../fetch/http.js";

// --- NovelUpdatesForums / Translated Scans: WordPress-based scanlation groups ---
export async function tocWordPressList(url) {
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
