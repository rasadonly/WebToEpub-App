// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// --- RealmRead (realmread.com): a Next.js App Router site (Supabase
// backend) hosting ~2,300 progression-fantasy / cultivation novels.
// Free, no login; CF-fronted but not blocking server fetches.
//   Novel page: /novel/<slug> — the HTML lists only chapters 1–25 +
//     the last chapter, but chapter URLs are sequential
//     (/novel/<slug>/chapter/<N>) and the total is in the page JSON
//     (chapter_count), so the TOC is constructed as chapters 1..N.
//   Chapter URL: /novel/<slug>/chapter/<N>.
//   Chapter prose: <div class="group relative transition-all
//     duration-300 rounded-lg opacity-100"> inside the single
//     <article> — one div per paragraph; each also holds a
//     "Comment on paragraph" button (SVG only) to strip.
//   Search is client-side only (no working server-side API), so no
//     dedicated search is wired — the generic engine search covers it.
// Verified live on A Will Eternal (1,314 chapters).
export const REALMREAD_ORIGIN = "https://www.realmread.com";

export function realmreadNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

export async function tocRealmRead(tocUrl) {
  const slug = realmreadNovelSlug(tocUrl);
  if (!slug)
    throw new Error("RealmRead: could not read the novel slug from the URL");
  const base = `${REALMREAD_ORIGIN}/novel/${encodeURIComponent(slug)}`;
  const html = await smartGetText(base, 15000, 45000);
  // Total chapter count: the page JSON carries "chapter_count":N for the
  // main novel first (later matches are "similar novels"). Cross-check
  // against the largest chapter number linked on the page for this novel
  // (it lists chapters 1–25 plus the last chapter, and similar novels).
  let total = 0;
  const cm = html.match(/chapter_count\\?":(\d+)/);
  if (cm) total = parseInt(cm[1], 10);
  let maxLink = 0;
  for (const m of html.matchAll(/\/novel\/[^/"?#]+\/chapter\/(\d+)/g)) {
    if (realmreadNovelSlug(m[0])?.toLowerCase() !== slug.toLowerCase()) continue;
    maxLink = Math.max(maxLink, parseInt(m[1], 10));
  }
  total = Math.max(total, maxLink);
  if (!total)
    throw new Error("RealmRead: no chapters found for this novel");
  const out = [];
  for (let n = 1; n <= total; n++) {
    out.push({
      url: `${base}/chapter/${n}`,
      title: `Chapter ${n}`,
      _num: n,
    });
  }
  return out;
}

export async function bodyRealmRead(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 15000, 45000));
  const texts = [];
  const article = doc.querySelector("article");
  const paras = article
    ? article.querySelectorAll(
        "div.group.relative.transition-all.duration-300.rounded-lg.opacity-100"
      )
    : [];
  for (const p of paras) {
    // The prose lives in the inner <div class="relative"><div>…</div></div>;
    // the sibling button container holds only SVG icons.
    const inner = p.querySelector("div.relative > div");
    const t = ((inner || p).textContent || "")
      .replace(/[\u200B\u200C\u200D\uFEFF]/g, "")
      .trim();
    if (t) texts.push(t);
  }
  if (!texts.length)
    throw new Error("RealmRead: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

export async function realmreadMeta(tocUrl) {
  const slug = realmreadNovelSlug(tocUrl);
  if (!slug) return null;
  const html = await smartGetText(
    `${REALMREAD_ORIGIN}/novel/${encodeURIComponent(slug)}`,
    15000,
    45000
  );
  const doc = parseHtml(html);
  const ogTitle =
    doc.querySelector('meta[property="og:title"]')?.getAttribute("content") ||
    "";
  // og:title is "<Title> by <Author> — Read Free | RealmRead".
  const title = ogTitle.split(" by ")[0].trim();
  if (!title) return null;
  const ogImage =
    doc.querySelector('meta[property="og:image"]')?.getAttribute("content") ||
    "";
  const ogDesc =
    doc.querySelector('meta[property="og:description"]')?.getAttribute("content") ||
    "";
  const authorMatch = ogTitle.match(/ by (.+?) — /);
  return {
    title,
    author: authorMatch ? authorMatch[1].trim() : "",
    cover: ogImage,
    description: String(ogDesc || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  };
}
