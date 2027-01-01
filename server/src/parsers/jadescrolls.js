// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.

// ---- JadeScrolls (jadescrolls.com) ----
// The site is a Next.js app: its pages are empty shells and the chapter data
// loads client-side from a public JSON API (api.jadescrolls.com/api), so
// there is nothing to scrape in the HTML. The API is open for reads.
import { tocPaginated } from "../fetch/http.js";

export const JADESCROLLS_API = "https://api.jadescrolls.com/api";

export const jadescrollsNovelIds = new Map();

export async function jadescrollsGet(path) {
  const res = await fetch(`${JADESCROLLS_API}${path}`, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`JadeScrolls API HTTP ${res.status} for ${path}`);
  return res.json();
}

export async function jadescrollsNovel(slug) {
  const novel = await jadescrollsGet(
    `/novels?slug=${encodeURIComponent(slug)}`
  );
  if (!novel || !novel.id)
    throw new Error(`JadeScrolls: novel not found for slug "${slug}"`);
  jadescrollsNovelIds.set(slug, novel.id);
  return novel;
}

export async function tocJadeScrolls(url) {
  const slug = new URL(url).pathname.split("/").filter(Boolean)[1];
  if (!slug)
    throw new Error("JadeScrolls: could not read the novel slug from the URL");
  const novel = await jadescrollsNovel(slug);
  const collect = (data) => ({ rawCount: (data.data || []).length, items: (data.data || [])
    .filter((ch) => (!ch.status || ch.status === "PUBLISHED") && ch.slug)
    .map((ch) => ({
      url: `https://jadescrolls.com/novel/${slug}/${ch.slug}`,
      title: ch.title || `Chapter ${ch.chapter_number}`,
      _num: typeof ch.chapter_number === "number" ? ch.chapter_number : Number.MAX_SAFE_INTEGER,
    })) });
  const first = await jadescrollsGet(`/novels-chapter/${novel.id}/chapters/list?page=1&limit=1000`);
  // Newest first: parallel via tocPaginated, but no ctx emit — the reader
  // preview must be reading order, and only the sorted list is.
  const items = await tocPaginated({
    host: "jadescrolls.com", firstItems: collect(first).items,
    totalPages: (first.meta && first.meta.total_pages) || 1,
    loadPage: (page) => jadescrollsGet(`/novels-chapter/${novel.id}/chapters/list?page=${page}&limit=1000`),
    collect,
  });
  // The API returns newest first; the converter expects reading order.
  items.sort((a, b) => a._num - b._num);
  if (!items.length)
    throw new Error("JadeScrolls: the site API returned no chapters");
  return items.map(({ url: u, title: t }) => ({ url: u, title: t }));
}

export async function bodyJadeScrolls(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const novelSlug = parts[1];
  const chapterSlug = parts[2];
  if (!novelSlug || !chapterSlug)
    throw new Error("JadeScrolls: bad chapter URL");
  let novelId = jadescrollsNovelIds.get(novelSlug);
  if (!novelId) novelId = (await jadescrollsNovel(novelSlug)).id;
  const ch = await jadescrollsGet(
    `/novels-chapter/${novelId}/chapters/${encodeURIComponent(chapterSlug)}`
  );
  if (ch && ch.type === "PREMIUM")
    throw new Error(
      "This chapter is locked on JadeScrolls (premium — it needs coins or a subscription there). Only a short preview is public, so it cannot be converted."
    );
  const html = String((ch && ch.content) || "").trim();
  if (!html) throw new Error("JadeScrolls returned an empty chapter");
  // The content opens with a "<p>Chapter N</p>" echo of the title, followed by
  // empty spacer paragraphs — drop both; the EPUB adds its own heading.
  const cleaned = html.replace(
    /^<p>\s*Chapter\s+\d+\s*<\/p>\s*(<p>\s*(<br\s*\/?>)?\s*<\/p>\s*)*/i,
    ""
  );
  return cleaned || html;
}
