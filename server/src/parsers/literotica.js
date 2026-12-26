// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom, textOf } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { incompleteError, getText, smartGetText } from "../fetch/http.js";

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

/** Highest page number (up to 400) the story at `pathname` links to. */
function litMaxPage(html, pathname) {
  let maxPage = 1;
  for (const a of linksFrom(html, 'https://www.literotica.com', 'a[href*="?page="]')) {
    const au = new URL(a.url);
    if (au.pathname === pathname) maxPage = Math.max(maxPage, parseInt(au.searchParams.get('page'), 10) || 1);
  }
  return Math.min(maxPage, 400);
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
    const maxPage = litMaxPage(html, u.pathname);
    const title = textOf(doc.querySelector('h1')) || 'Chapter 1';
    if (maxPage <= 1) return [{ url: base, title }];
    // Page 1 is marked too: bodyLiterotica reads an unmarked story whole.
    const pages = [{ url: `${base}?page=1`, title }];
    for (let p = 2; p <= maxPage; p++) pages.push({ url: `${base}?page=${p}`, title: `Page ${p}` });
    return pages;
  }

  // Author page (legacy selectors).
  return litCleanToc(linksFrom(html, origin, 'table.st a[href], .a-story-link a[href]'));
}

// A story address holds the whole story, so its ?page=N pages are joined; an
// address with ?page=N (a single story's own list) is that page alone.
export async function bodyLiterotica(url) {
  const base = url.split(/[?#]/)[0];
  const { pathname, searchParams } = new URL(url);
  const only = parseInt(searchParams.get('page'), 10) || 0;
  const parts = [];
  for (let page = only || 1, last = page; page <= last; page++) {
    const html = await getText(page > 1 ? `${base}?page=${page}` : base).catch((e) => {
      throw page > 1 ? incompleteError(`chapter: page ${page} of this story could not be read`, e) : e;
    });
    const part = extractWithSelector(parseHtml(html), '[class*="article__content"], .aa_ht, .b-story-body-x, #story_text, .story-body');
    if (!part && page > 1) throw incompleteError(`chapter: page ${page} of this story could not be read`);
    parts.push(part);
    if (!only) last = Math.max(last, litMaxPage(html, pathname));
  }
  return parts.join("\n");
}
