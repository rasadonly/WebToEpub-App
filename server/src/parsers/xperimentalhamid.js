// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { getJson, smartGetText } from "../fetch/http.js";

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
