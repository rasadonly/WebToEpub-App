// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { fetchPagesComplete, getText } from "../fetch/http.js";

// --- LightNovelWorld family: /chapters?page=N ---
export async function tocLightNovelWorld(url) {
  const base = url.split("?")[0].replace(/\/$/, "").replace(/\/chapters$/, "");
  const firstUrl = `${base}/chapters`;
  const html = await getText(firstUrl);
  const doc = parseHtml(html);
  const pick = (h) => linksFrom(h, firstUrl, "ul.chapter-list a", ".chapter-title");
  let items = pick(html);
  const maxPage = [...doc.querySelectorAll(".pagination a[href*='page=']")]
    .map((a) => parseInt(new URL(absoluteUrl(firstUrl, a.getAttribute("href"))).searchParams.get("page") || "0"))
    .reduce((a, b) => Math.max(a, b), 1);
  if (maxPage > 1) {
    const urls = [];
    for (let p = 2; p <= Math.min(maxPage, 400); p++) urls.push(`${firstUrl}?page=${p}`);
    const htmls = await fetchPagesComplete(urls, 4, (u) => getText(u));
    htmls.forEach((h) => h && items.push(...pick(h)));
  }
  return dedupeByUrl(items);
}
