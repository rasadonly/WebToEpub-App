// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { getText, httpGet } from "../fetch/http.js";

// --- LightNovel.to (lightnovel.to): a Next.js site with an open chapters
// API. The novel page only renders 16 chapters (first 4 + last 12); the
// full list comes from GET /api/novel-chapters?slug=<slug>, which the
// site's own "Show all" button calls (verified live: 216 chapters for
// Ascendance of a Bookworm, each {id, slug, number, title}). Chapter
// prose lives in the .ln-prose div of the chapter page. The /api/search
// endpoint exists but returns {"total":0,"results":[]} for every query
// (verified in a real browser too), so search parses the
// server-rendered /search?q=... page instead.
export const LIGHTNOVELTO_API = "https://lightnovel.to/api";

export const LIGHTNOVELTO_ORIGIN = "https://lightnovel.to";

export function lightNovelToNovelSlug(url) {
  const m = String(url || "").match(/\/novel\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Search lightnovel.to's catalogue via the server-rendered search page. */

export async function tocLightNovelTo(url) {
  const novelSlug = lightNovelToNovelSlug(url);
  if (!novelSlug)
    throw new Error(
      "LightNovel.to: could not read the novel slug from the URL"
    );
  const res = await httpGet(
    `${LIGHTNOVELTO_API}/novel-chapters?slug=${encodeURIComponent(novelSlug)}`,
    {
      Accept: "application/json",
      Referer: `${LIGHTNOVELTO_ORIGIN}/novel/${novelSlug}`,
    }
  );
  if (!res.ok)
    throw new Error(`LightNovel.to chapters API HTTP ${res.status}`);
  const data = await res.json();
  const chaps = Array.isArray(data) ? data : data?.chapters || [];
  if (!chaps.length)
    throw new Error("LightNovel.to: no chapters found for this novel");
  return chaps
    .filter((ch) => ch?.slug)
    .map((ch) => ({
      url: `${LIGHTNOVELTO_ORIGIN}/novel/${novelSlug}/${ch.slug}`,
      title: ch.title || `Chapter ${ch.number ?? ""}`.trim(),
      _num: typeof ch.number === "number" ? ch.number : undefined,
    }));
}

export async function bodyLightNovelTo(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const content = extractWithSelector(doc, ".ln-prose");
  if (!content || content.replace(/<[^>]+>/g, "").trim().length < 30)
    throw new Error("LightNovel.to: this chapter has no readable content");
  return content;
}
