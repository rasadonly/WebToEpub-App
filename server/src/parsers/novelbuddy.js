// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { getJson, getText } from "../fetch/http.js";

export async function novelBuddyTitleId(url) {
  // New-style: /titles/{id}-{slug} -> id is the part before the first '-'.
  // Old-style: /novel/{slug} -> resolve the slug through the API.
  const u = new URL(url);
  const parts = u.pathname.split("/").filter(Boolean);
  if (parts[0] === "titles" && parts[1]) return parts[1].split("-")[0];
  const slug = parts.includes("novel") ? parts[parts.indexOf("novel") + 1] : parts[parts.length - 1];
  // Primary: by-slug lookup. It 500s for some novels (e.g. god-of-tricksters,
  // verified 2026-11-25) and the fetcher's retry/proxy chain makes a failing
  // lookup take 80s+, far past the 24s TOC timeout — so race it against an
  // 8s cap and fall back to the search API on slowness or failure. The
  // search returns the exact-slug match's id in ~1s.
  let id = null;
  try {
    const bySlug = getJson(`https://api.novelbuddy.me/titles/by-slug/${slug}`).catch(() => null);
    const cap = new Promise((r) => setTimeout(() => r(null), 5000));
    const lookup = await Promise.race([bySlug, cap]);
    const newUrl = lookup?.data?.new_url || "";
    id = newUrl.split("/titles/")[1]?.split("-")[0] || null;
  } catch {
    /* fall through to the search fallback */
  }
  if (!id) {
    try {
      const res = await getJson(
        `https://api.novelbuddy.me/titles/search?q=${encodeURIComponent(slug)}&page=1&limit=5`
      );
      const items = res?.data?.items || [];
      const hit = items.find((n) => n?.slug === slug);
      if (hit?.id) id = hit.id;
    } catch {
      /* fall through to the error below */
    }
  }
  if (!id) throw new Error("NovelBuddy: title id not found for slug " + slug);
  return id;
}

export async function tocNovelBuddy(url) {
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
  const chaps = listJson?.data?.chapters || [];
  return chaps
    .slice()
    .reverse()
    .map((c, i) => ({
      url: `${base}/titles/${mangaId}/chapters/${c.id || c._id}`,
      title: c.name || c.title || `Chapter ${i + 1}`,
    }));
}

export async function bodyNovelBuddy(url) {
  return (await getJson(url))?.data?.chapter?.content || "";
}
