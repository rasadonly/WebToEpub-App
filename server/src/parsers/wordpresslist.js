// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { linksFrom } from "../fetch/generic.js";
import { plainText } from "../fetch/html.js";
import { fetchPagesComplete, getJson, getText } from "../fetch/http.js";

// --- NovelUpdatesForums / Translated Scans: WordPress-based scanlation groups ---
export async function tocWordPressList(url) {
  const html = await getText(url);
  const origin = new URL(url).origin;
  // Try WP REST API
  const slug = new URL(url).pathname.split('/').filter(Boolean).pop();
  let category = null;
  try {
    category = (await getJson(`${origin}/wp-json/wp/v2/categories?slug=${slug}`))?.[0];
  } catch {}
  if (category?.id && category.count) {
    const pages = Array.from({ length: Math.ceil(category.count / 100) }, (_, i) =>
      `${origin}/wp-json/wp/v2/posts?categories=${category.id}&per_page=100&orderby=date&order=asc&page=${i + 1}`);
    const posts = (await fetchPagesComplete(pages, 4, (u) => getJson(u))).flat();
    return posts.map(p => ({ url: p.link, title: plainText(p.title?.rendered) || p.slug }));
  }
  return linksFrom(html, url, '.entry-content a[href], .post-content a[href]')
    .filter(i => /chapter|chap|ch[-_]?\d|episode|part[-_]?\d/i.test(i.title + i.url));
}
