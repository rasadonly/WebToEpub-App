// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { buildUrl, sleep } from "../fetch/http.js";
import { fetchChapterContent } from "./_shared.js";

// --- Noveli.to (noveli.to / "Novelito"): a Vite SPA whose pages are
// client-side shells, so TOC/chapters come from its open REST API.
// No login needed. The chapter-content endpoint returns 403 to plain
// requests ("automated scraping agents are strictly prohibited"), so
// every API call sends a browser User-Agent + Referer.
//   GET /api/novels/<slug>                        -> novel meta (title,
//     author, cover_image [relative], description [HTML], chapter_count)
//   GET /api/novels/<slug>/chapters               -> ALL chapters in one
//     call (limit/offset are ignored); each has chapter_number, title,
//     slug. Reader URL: /novel/<novel-slug>/<chapter-slug>.
//   GET /api/novels/<slug>/chapters/<chapter-slug> -> chapter detail;
//     the prose is in `paragraphs` (a list of {id, text, html}), NOT
//     in content/raw_content/compressed_content (all null). The first
//     paragraphs are reader-settings UI that leaked into the list
//     ("Provided by Noveli.to", "Settings", "Font Size", "A", "16px",
//     "Font Family", "Background Color") plus a support footer at the
//     end — filtered by exact text. Paragraphs also carry zero-width
//     characters (U+200B/U+200C/U+200D), stripped here.
//   GET /api/novels/search?q=&limit=              -> search results.
// NOTE: a chapter slug's embedded number is the SOURCE site's number
// and does NOT match noveli's chapter_number (ch. 500's slug says 503),
// so chapters are always fetched by slug, never by parsed number.
export const NOVELI_API = "https://noveli.to/api";

export const NOVELI_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

// noveli.to sits behind Cloudflare, which blocks the Heroku server's
// datacenter IP (403) even with a browser User-Agent. Route the API
// calls through a CORS proxy instead. Proxy behaviour is endpoint-
// specific (verified live 2026-11-08): the self-hosted CF Worker
// proxy opens the list/meta/search endpoints but noveli.to refuses
// chapter DETAIL through it ("direct chapter extraction is not
// permitted"), while the Lovable proxy opens all four endpoints.
// So try Lovable first, then the CF Worker, then direct (direct works
// from non-Heroku environments).
export const NOVELI_PROXIES = [
  "https://loveable-proxy-forwebtoepub.lovable.app/api/proxy?url=",
  "https://epub-cors-proxy.telegram-cf-proxy.workers.dev/api/proxy?url=",
  "",
];

export async function noveliGet(path, novelSlug) {
  const target = `${NOVELI_API}${path}`;
  let lastErr = null;
  for (let pi = 0; pi < NOVELI_PROXIES.length; pi++) {
    const proxy = NOVELI_PROXIES[pi];
    try {
      const res = await fetch(buildUrl(proxy, target), {
        headers: {
          "User-Agent": NOVELI_UA,
          Accept: "application/json",
          Referer: novelSlug
            ? `https://noveli.to/novel/${novelSlug}`
            : "https://noveli.to/",
        },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok)
        throw new Error(`Noveli API HTTP ${res.status} for ${path}`);
      return await res.json(); // a proxy's HTML page moves on to the next proxy
    } catch (e) {
      lastErr = e;
      // noveli.to rate-limits chapter detail after a burst of ~8 requests
      // (2026-11-26: a 16-concurrent job failed half its chapters, while
      // sequential fetches all succeeded). Don't burn through the remaining
      // proxies in the same second — pause so the throttle window can pass.
      if (pi < NOVELI_PROXIES.length - 1) await sleep(2000);
    }
  }
  throw lastErr || new Error(`Noveli API failed for ${path}`);
}

export function noveliNovelSlug(url) {
  const m = String(url || "").match(/\/novels?\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

export function noveliChapterSlug(url) {
  // Reader URLs are /novel/<novel-slug>/<chapter-slug> (the site also
  // serves /novels/<slug> for novel pages, so accept both).
  const m = String(url || "").match(/\/novels?\/[^/?#]+\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : null;
}

export async function noveliNovelMeta(novelSlug) {
  const n =
    (await noveliGet(`/novels/${encodeURIComponent(novelSlug)}`, novelSlug))
      ?.data || {};
  const cover = n?.cover_image
    ? n.cover_image.startsWith("http")
      ? n.cover_image
      : `https://noveli.to${n.cover_image.startsWith("/") ? "" : "/"}${n.cover_image}`
    : "";
  return {
    title: n?.title || "",
    author: n?.author || "",
    cover,
    description: String(n?.description || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  };
}

export async function tocNoveli(url) {
  const novelSlug = noveliNovelSlug(url);
  if (!novelSlug)
    throw new Error("Noveli: could not read the novel slug from the URL");
  const data = await noveliGet(
    `/novels/${encodeURIComponent(novelSlug)}/chapters`,
    novelSlug
  );
  const chaps = data?.chapters || [];
  if (!chaps.length)
    throw new Error("Noveli: no chapters found for this novel");
  return chaps
    .filter((ch) => ch?.slug)
    .map((ch) => ({
      url: `https://noveli.to/novel/${novelSlug}/${ch.slug}`,
      title: ch.title || `Chapter ${ch.chapter_number ?? ""}`.trim(),
      _num:
        typeof ch.chapter_number === "number"
          ? ch.chapter_number
          : undefined,
    }));
}

// Reader-settings UI that leaks into the chapter `paragraphs` list,
// plus the support footer. Matched on exact trimmed text.
export const NOVELI_JUNK_PARAGRAPHS = new Set([
  "Provided by Noveli.to",
  "Settings",
  "Font Size",
  "A",
  "16px",
  "Font Family",
  "Background Color",
  "If you want to support more free releases please read on Noveli.to",
]);

export async function bodyNoveli(url) {
  const novelSlug = noveliNovelSlug(url);
  const chapterSlug = noveliChapterSlug(url);
  if (!novelSlug || !chapterSlug)
    throw new Error(
      "Noveli: could not read the novel/chapter slug from the URL"
    );
  const data = await noveliGet(
    `/novels/${encodeURIComponent(novelSlug)}/chapters/${encodeURIComponent(chapterSlug)}`,
    novelSlug
  );
  const paras = data?.chapter?.paragraphs || [];
  const texts = paras
    .map((p) => (typeof p === "string" ? p : p?.text || ""))
    // Strip zero-width characters used as invisible watermarking.
    .map((t) => t.replace(/[\u200B\u200C\u200D\uFEFF]/g, ""))
    .map((t) => t.trim())
    .filter((t) => t && !NOVELI_JUNK_PARAGRAPHS.has(t));
  // Some chapters were never fully imported into noveli.to: the API
  // returns only the reader chrome and the chapter title (word_count
  // ~20, no prose). The full text still lives on the chapter's source
  // site (source_url, e.g. novelbuddy), so fetch it there instead of
  // shipping an empty chapter. A chapter counts as empty when nothing
  // survives the junk filter, when all that survives is the title
  // itself, or when the surviving text is under 100 chars.
  const chapterTitle = (data?.chapter?.title || "").trim();
  const onlyTitle =
    texts.length > 0 &&
    chapterTitle.length > 0 &&
    texts.every((t) => chapterTitle.includes(t) || t.includes(chapterTitle));
  const proseLen = texts.join(" ").length;
  const sourceUrl = data?.chapter?.source_url || "";
  if ((!texts.length || onlyTitle || proseLen < 100) && sourceUrl) {
    try {
      const srcHost = new URL(sourceUrl).hostname;
      if (srcHost && !srcHost.includes("noveli.to")) {
        const html = await fetchChapterContent(sourceUrl);
        if (html && html.replace(/<[^>]+>/g, "").trim().length >= 100)
          return html;
      }
    } catch {
      /* source fetch failed — fall through to the noveli text below */
    }
  }
  if (!texts.length)
    throw new Error("Noveli: this chapter has no readable content");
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
