// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { getJson, smartGetText, tocPaginated } from "../fetch/http.js";

// --- XperimentalHamid (xperimentalhamid.com, WordPress blog, ~2 novels) ---
// The tag-archive TOC would need a ~784-page walk, so the TOC uses the
// WordPress REST API instead: resolve the novel's tag slug to a tag id
// (GET /wp-json/wp/v2/tags?slug=<slug>), then walk
// /wp-json/wp/v2/posts?tags=<id>&per_page=100&page=N in batches of 5,
// keeping posts titled "Chapter N of ...". Verified live 2026-12-06:
// tag the-amazing-son-in-law = id 1132; range-page chain walk only
// reaches ch 2383–6000 of 7,340, so the WP route is the complete one.
export async function xperimentalhamidTagSlug(url) {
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

export async function tocXperimentalhamid(url) {
  const slug = await xperimentalhamidTagSlug(url);
  const tags = await getJson(
    `https://xperimentalhamid.com/wp-json/wp/v2/tags?slug=${encodeURIComponent(slug)}`,
    15000
  );
  const tag = Array.isArray(tags) ? tags[0] : null;
  if (!tag?.id) throw new Error("XperimentalHamid: tag not found for " + slug);
  const byNum = new Map();
  const ranges = [];
  const pageUrl = (n) => `https://xperimentalhamid.com/wp-json/wp/v2/posts?tags=${tag.id}&per_page=100&page=${n}`;
  // Tag post count gives the page total; past the last page WP answers
  // 400. Helper retries a failed page once, then incomplete — a
  // transient failure must not stop the walk short (7,340 chapters).
  const totalPages = tag.count > 0 ? Math.min(150, Math.ceil(tag.count / 100)) : null;
  const loadPage = (n) => getJson(pageUrl(n), 15000)
    .catch((e) => { if (e?.status === 400 || e?.status === 404) return []; throw e; });
  const collectPosts = (posts) => ({
    rawCount: Array.isArray(posts) ? posts.length : 0,
    items: (Array.isArray(posts) ? posts : []).map((post) => ({ url: post.link || `post:${post.id}`, title: '', _post: post })),
  });
  const first = collectPosts(await loadPage(1));
  const found = totalPages
    ? await tocPaginated({ host: 'xperimentalhamid.com', firstItems: first.items, totalPages, concurrency: 5, retries: 2, retryAfterWalk: true, loadPage, collect: collectPosts, dedupe: false, allowEmptyPages: true })
    : first.rawCount < 100 ? first.items
    : await tocPaginated({ host: 'xperimentalhamid.com', firstItems: first.items, maxPages: 150, pageSize: 100, concurrency: 5, retries: 2, retryAfterWalk: true, loadPage, collect: collectPosts, dedupe: false });
  const loaded = new Map([[1, found.map((i) => i._post)]]);
  for (const n of [...loaded.keys()].sort((a, b) => a - b)) {
    const posts = loaded.get(n);
    for (const p of Array.isArray(posts) ? posts : []) {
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
