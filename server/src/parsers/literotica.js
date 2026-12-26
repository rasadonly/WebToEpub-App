// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom, textOf } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { getText, smartGetText } from "../fetch/http.js";

// --- KnoxT / KnoxT Space: WP-based EN translation ---

// --- Chrysanthemum Garden: WP-based BL/danmei translations ---

// --- Genesis Translations: WP-based translation group ---

// --- Novel Nest: aggregator with chapter list ---

// --- NovelMtl: simple HTML chapter list ---

// --- Literotica: a series' chapters all sit on ONE series page
// (/series/se/{id-or-slug}) inside a "Table of Contents" section; story
// pages (/s/{slug}) link their series and otherwise paginate themselves
// with ?page=N anchors. Page-wide /s/ sweeps pollute the TOC with the
// series URL's own ?dialog=new-story variant, /comments links and other
// stories' footer slugs, so every result is cleaned of those.
export function litCleanToc(items) {
  return dedupeByUrl((items || []).filter((i) =>
    i.url && !i.url.includes('?dialog=') && !/\/comments\/?($|\?)/.test(i.url)));
}

export async function tocLiterotica(url) {
  const origin = 'https://www.literotica.com';
  const u = new URL(url);
  const html = await smartGetText(url);
  const doc = parseHtml(html);

  if (u.pathname.includes('/series/')) {
    // Primary: the anchors inside the "Table of Contents" container.
    const heads = [...doc.querySelectorAll('h1, h2, h3')];
    const h = heads.find((el) => textOf(el).toLowerCase() === 'table of contents');
    if (h) {
      let node = h;
      for (let up = 0; up < 4 && node; up++) {
        node = node.parentElement;
        if (!node) break;
        const items = [...node.querySelectorAll('a[href*="/s/"]')].map((a) => ({
          url: absoluteUrl(origin, a.getAttribute('href')),
          title: textOf(a),
        }));
        const cleaned = litCleanToc(items);
        if (cleaned.length) return cleaned;
      }
    }
    // Fallback: on the sampled series pages the page-wide /s/ anchor set is
    // exactly the chapter set once dialog/comment variants are removed.
    return litCleanToc(linksFrom(html, origin, 'a[href*="/s/"]'));
  }

  if (u.pathname.startsWith('/s/')) {
    // A story in a series: recurse into the series page for the full list.
    const seriesLink = linksFrom(html, origin, 'a[href*="/series/se/"]')
      .find((i) => new URL(i.url).pathname.startsWith('/series/se/'));
    if (seriesLink) return tocLiterotica(seriesLink.url);
    // Single story: its own pagination anchors give the page count.
    const base = url.split('?')[0];
    let maxPage = 1;
    for (const a of linksFrom(html, origin, 'a[href*="?page="]')) {
      const au = new URL(a.url);
      if (au.pathname === u.pathname) {
        maxPage = Math.max(maxPage, parseInt(au.searchParams.get('page') || '1', 10));
      }
    }
    const title = textOf(doc.querySelector('h1')) || 'Chapter 1';
    if (maxPage <= 1) return [{ url: base, title }];
    const pages = [{ url: base, title }];
    for (let p = 2; p <= Math.min(maxPage, 400); p++) pages.push({ url: `${base}?page=${p}`, title: `Page ${p}` });
    return pages;
  }

  // Author page (legacy selectors).
  return litCleanToc(linksFrom(html, origin, 'table.st a[href], .a-story-link a[href]'));
}

export async function bodyLiterotica(url) {
  const doc = parseHtml(await getText(url));
  return extractWithSelector(doc, '[class*="article__content"], .aa_ht, .b-story-body-x, #story_text, .story-body');
}
