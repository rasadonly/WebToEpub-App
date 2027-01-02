// NovelBuddy (novelbuddy.com/.me/.io) and WebNovelOnline
// (webnovelonline.com). Both are client-side shells over the same JSON API
// (api.novelbuddy.me — the WebNovelOnline bundle calls it directly), so the
// book page HTML carries no chapter list or meta; resolve through the API.
//
// URL shapes seen live (2 Jan 2027):
//   novelbuddy.me/titles/{id}-{slug}            (current)
//   novelbuddy.com/novel/{slug}                 (old)
//   webnovelonline.com/novel/{slug}             (SPA route, hyphen slug)
//   webnovelonline.com/novel/{slug_with_underscores}
//     Legacy/SEO spelling. The API rejects it outright: by-slug answers
//     400 "title_slug must contain only lowercase letters, numbers, and
//     hyphens" and search q=the_beginning_after_the_end returns items: [],
//     while the hyphen slug resolves in ~0.5 s. Normalise "_" (and spaces
//     / a trailing .html) to "-" before any API call — that was the whole
//     webnovelonline zero-chapters bug.
//   Either book route may carry a chapter segment after the slug; the slug
//   is still the segment after /novel/ (or the id before the first "-" of
//   /titles/{id}-{slug}).
import { parseHtml } from "../fetch/html.js";
import { getJson, getText } from "../fetch/http.js";

export function novelBuddySlug(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const raw = parts.includes("novel")
    ? parts[parts.indexOf("novel") + 1]
    : parts[parts.length - 1];
  if (!raw) return "";
  let slug = raw;
  try { slug = decodeURIComponent(raw); } catch { /* keep raw */ }
  return slug
    .toLowerCase()
    .replace(/\.html?$/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export async function novelBuddyTitleId(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  if (parts[0] === "titles" && parts[1]) return parts[1].split("-")[0];
  const slug = novelBuddySlug(url);
  if (!slug) throw new Error("NovelBuddy: title id not found (no slug in URL)");
  // Primary: by-slug lookup. It 500s for some novels (e.g. god-of-tricksters,
  // verified 2026-11-25) and the fetcher's retry/proxy chain makes a failing
  // lookup take 80s+, far past the 24s TOC timeout — so race it against a
  // 5s cap and fall back to the search API on slowness or failure. The
  // search returns the exact-slug match's id in ~1s. Search words, not the
  // slug: q=the beginning after the end hits, the underscore form misses.
  let id = null;
  try {
    const bySlug = getJson(`https://api.novelbuddy.me/titles/by-slug/${slug}`).catch(() => null);
    const cap = new Promise((r) => setTimeout(() => r(null), 5000));
    const lookup = await Promise.race([bySlug, cap]);
    const newUrl = lookup?.data?.new_url || "";
    id = lookup?.data?.title_sqid || newUrl.split("/titles/")[1]?.split("-")[0] || null;
  } catch {
    /* fall through to the search fallback */
  }
  if (!id) {
    try {
      const res = await getJson(
        `https://api.novelbuddy.me/titles/search?q=${encodeURIComponent(slug.replace(/-/g, " "))}&page=1&limit=5`
      );
      const items = res?.data?.items || [];
      // Exact slug only: the first hit for a missing slug is a different
      // book, and listing it would ship the wrong novel.
      const hit = items.find((n) => n?.slug === slug);
      if (hit?.id) id = hit.id;
    } catch {
      /* fall through to the error below */
    }
  }
  if (!id) throw new Error("NovelBuddy: title id not found for slug " + slug);
  return id;
}

// The live payload (2 Jan 2027, TBATE 532 ch) carries no premium field —
// {id,url,name,slug,views,comments_count,updated_at,number} — but exclude
// a chapter if the API ever marks it paid/locked, rather than listing a
// chapter whose body will come back as a teaser.
const isPremiumChapter = (c) =>
  c?.is_premium === true || c?.isPremium === true || c?.premium === true ||
  c?.is_locked === true || c?.isLocked === true || c?.locked === true ||
  c?.is_free === false || c?.isFree === false ||
  /^(premium|paid|locked|vip|platinum)$/i.test(String(c?.access || c?.type || c?.tier || ""));

export async function tocNovelBuddy(url, ctx = null) {
  // The redesigned site (novelbuddy.me, /titles/{id}-{slug}) no longer embeds
  // __NEXT_DATA__, but its underlying API is unchanged — and the book page
  // itself is Cloudflare-walled for server fetches, so resolve through the
  // API first and only fall back to parsing the page.
  let apiUrl = "https://api.novelbuddy.me";
  let mangaId = null;
  try {
    mangaId = await novelBuddyTitleId(url);
  } catch {
    try {
      const doc = parseHtml(await getText(url));
      const nextData = doc.querySelector("script#__NEXT_DATA__");
      if (nextData?.textContent) {
        const pageProps = JSON.parse(nextData.textContent)?.props?.pageProps || {};
        apiUrl = pageProps?.siteConfig?.apiUrl || apiUrl;
        mangaId = pageProps?.manga?.id || pageProps?.item?.id || pageProps?.data?.id || null;
      }
    } catch {
      /* rethrow below */
    }
  }
  if (!mangaId) throw new Error("NovelBuddy: title id not found");
  const base = apiUrl.replace(/\/$/, "");
  // The chapters payload is large (god-of-tricksters: 511 KB / 2,132 ch,
  // ~11.5s) — the default 7s httpGet timeout aborts the direct fetch and
  // the proxies then fail with 401, so the TOC returns 0 chapters.
  const listJson = await getJson(`${base}/titles/${mangaId}/chapters`, 20000);
  const chaps = (listJson?.data?.chapters || []).filter((c) => (c?.id || c?._id) && !isPremiumChapter(c));
  // API lists newest first; `number` is the reading order when present
  // (it also orders prologues/specials the name sort would misplace).
  const ordered = chaps.every((c) => Number.isFinite(Number(c.number)))
    ? chaps.slice().sort((a, b) => Number(a.number) - Number(b.number))
    : chaps.slice().reverse();
  const seen = new Set();
  const items = [];
  for (const c of ordered) {
    const itemUrl = `${base}/titles/${mangaId}/chapters/${c.id || c._id}`;
    if (seen.has(itemUrl)) continue;
    seen.add(itemUrl);
    items.push({ url: itemUrl, title: c.name || c.title || `Chapter ${items.length + 1}` });
  }
  // One API call, but emit the opening batch at once so the live reader
  // opens while the sink records the rest.
  try { ctx?.emit?.(items.slice(0, 50), { pagesDone: 1, pagesTotal: 1 }); } catch { /* preview only */ }
  if (items.length > 50) {
    try { ctx?.emit?.(items.slice(50), { pagesDone: 1, pagesTotal: 1 }); } catch { /* preview only */ }
  }
  return items;
}

export async function bodyNovelBuddy(url) {
  const chapter = (await getJson(url))?.data?.chapter || {};
  if (isPremiumChapter(chapter)) {
    throw Object.assign(
      new Error("This chapter is premium/locked on NovelBuddy, so it cannot be converted."),
      { lockedChapter: true }
    );
  }
  return chapter.content || "";
}
