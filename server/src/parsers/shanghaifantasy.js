// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { getJson, getText, tocPaginated } from "../fetch/http.js";

export async function tocShanghaiFantasy(url, ctx = null) {
  let html = await getText(url);
  let cat = html.match(/data-cat=["']?(\d+)/i)?.[1];
  if (!cat) {
    const novel = html.match(/href=["'](https?:\/\/shanghaifantasy\.com\/novel\/[^"']+)["']/i)?.[1];
    if (novel) {
      html = await getText(novel);
      cat = html.match(/data-cat=["']?(\d+)/i)?.[1];
    }
  }
  if (!cat) throw new Error("Shanghai Fantasy: chapter list id not found");
  const loadPage = (page) => getJson(
    `https://shanghaifantasy.com/wp-json/fiction/v1/chapters?category=${cat}&order=asc&page=${page}&per_page=100`
  );
  const collect = (json) => ({
    rawCount: Array.isArray(json) ? json.length : 0,
    items: (Array.isArray(json) ? json : [])
      .filter((c) => c && c.permalink && !c.locked)
      .map((c) => ({ url: c.permalink, title: String(c.title || "").trim() })),
  });
  const first = await loadPage(1);
  if (!Array.isArray(first) || !first.length) return [];
  // Rate wall at ~14 req/min: 2 lanes (httpGet throttle spacing still
  // applies), speculative batches stop at the first short page.
  const out = first.length < 100 ? collect(first).items : await tocPaginated({
    ctx, host: "shanghaifantasy.com", firstItems: collect(first).items,
    maxPages: 100, concurrency: 2, pageSize: 100, loadPage, collect,
  });
  return dedupeByUrl(out);
}

export async function bodyShanghaiFantasy(url) {
  const doc = parseHtml(await getText(url));
  doc.querySelectorAll(".patreon1, nav, button, template, #comments, footer, .hideme, .ai-viewports, .code-block, script, ins").forEach((e) => e.remove());
  return extractWithSelector(doc, "div.contenta, body > div.flex, article");
}
