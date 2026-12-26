// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { extractChapterFromHtml, textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText, retryTocPage, smartGetText } from "../fetch/http.js";

// --- NovelCool: .chp-item a — all chapters on one page, reverse order ---
// Since ~21 Dec 2026 the site server-side rewrites chapter hrefs to ad
// redirects (mechanismexplained.com/go/rds/...) on every egress we have
// (Heroku, both peers, Firecrawl), so the TOC anchors carry no real URLs.
// The latest-chapter link survives, and each chapter page embeds clean
// pre_page/next_page JS vars — so walk the prev chain from the latest
// chapter. Sequential by necessity; capped to bound TOC time.
export async function tocNovelCool(url) {
  const base = url.split('?')[0].replace(/\/$/, '').replace(/\/chapter\/.*$/, '');
  const html = await getText(base);
  const doc = parseHtml(html);
  const out = [];
  const titles = [];
  doc.querySelectorAll('.chp-item a[href]').forEach(a => {
    const title = a.getAttribute('title') || textOf(a.querySelector('.chapter-item-title')) || textOf(a);
    if (title) titles.push(title.trim());
    const href = a.getAttribute('href');
    if (!href || !href.includes('/chapter/')) return;
    out.push({ url: absoluteUrl(base, href), title });
  });
  if (out.length) return out.reverse(); // site shows newest-first
  // Ad-wrapped hrefs: anchor on the surviving latest-chapter link and
  // walk pre_page vars backwards.
  const anchor = html.match(/href="(https?:\/\/[^"]*novelcool\.com\/chapter\/[^"]+\/\d+\.html)"/);
  if (!anchor) return [];
  const chain = [anchor[1]];
  const seen = new Set(chain);
  let current = anchor[1];
  for (let i = 0; i < 2000; i++) {
    let page;
    page = await retryTocPage(() => getText(current), chain.length - 1);
    if (!page) break;
    const m = page.match(/pre_page\s*=\s*"(https?:\/\/[^"]*novelcool\.com\/chapter\/[^"]+\/\d+\.html)"/);
    if (!m || seen.has(m[1])) break;
    chain.push(m[1]);
    seen.add(m[1]);
    current = m[1];
  }
  chain.reverse();
  const orderedTitles = titles.reverse();
  return chain.map((u, i) => ({
    url: u,
    title: orderedTitles.length === chain.length
      ? orderedTitles[i]
      : decodeURIComponent(u.split('/').slice(-2)[0]).replace(/-/g, ' '),
  }));
}

// NovelCool chapters paginate: next_page points at {id}-2.html, -3.html…
// for the same chapter. Merge all pages or every chapter is truncated.
export async function bodyNovelCool(url) {
  const parts = [];
  let current = url;
  const seen = new Set();
  for (let i = 0; i < 10 && current && !seen.has(current); i++) {
    seen.add(current);
    const rawHtml = await smartGetText(current, 20000, 75000);
    const html = extractChapterFromHtml(rawHtml, current, "novelcool", "");
    if (html) parts.push(html);
    const m = rawHtml.match(/next_page\s*=\s*"(https?:\/\/[^"]*novelcool\.com\/chapter\/[^"]+\/\d+-\d+\.html)"/);
    current = m ? m[1] : null;
  }
  return parts.join("\n");
}
