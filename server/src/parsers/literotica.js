// Literotica: bare-domain API first (2 Jan 2027, step4a triage).
//
// www.literotica.com HTML is bot-walled from datacenter egress (prod
// evidence: both sampled series 0 emitted), but the bare-domain API is
// open: GET https://literotica.com/api/3/... answers series, story (with
// full ordered series items + pageText) and search JSON with no account.
// Reading is free site-wide — no premium/login chapters exist to exclude.
// The old www HTML scrape stays as fallback (author pages, non-numeric
// series slugs, API outage); it only runs when the API route cannot answer.
import { dedupeByUrl, linksFrom, textOf } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { getJson, incompleteError, getText, smartGetText } from "../fetch/http.js";

const API = "https://literotica.com/api/3";
const SITE = "https://www.literotica.com";

async function litJson(url) {
  const d = await getJson(url);
  if (!d || d.success === false)
    throw new Error(`Literotica API: ${d?.message || "empty answer"} (${url})`);
  return d;
}

const params = (obj) => `?params=${encodeURIComponent(JSON.stringify(obj))}`;

/** Search the bare-domain API; shared by the search module + series lookup. */
export async function literoticaSearchApi(query) {
  const d = await litJson(`${API}/search/stories${params({ q: query })}`);
  return Array.isArray(d.data) ? d.data : [];
}

async function litStory(slug) {
  const d = await litJson(`${API}/stories/${encodeURIComponent(slug)}`);
  if (!d.submission?.title) throw new Error(`Literotica API: no story for ${slug}`);
  return d;
}

/** Ordered chapter list from a story payload's series block, or null. */
function litSeriesItems(submission) {
  const ser = submission?.series;
  if (!ser?.items?.length) return null;
  const byId = new Map(ser.items.map((i) => [i.id, i]));
  const order = Array.isArray(ser.meta?.order) && ser.meta.order.length
    ? ser.meta.order
    : ser.items.map((i) => i.id);
  const ordered = order.map((id) => byId.get(id)).filter(Boolean);
  if (ordered.length !== order.length)
    throw incompleteError(
      `chapter list: series lists ${order.length} parts but only ${ordered.length} could be read`
    );
  return ordered.map((i) => ({ url: `${SITE}/s/${i.url}`, title: i.title || "" }));
}

/** Series id -> one part's slug, via series title + search filtered by id. */
async function litSeriesPartSlug(seriesId) {
  const s = (await litJson(`${API}/series/${seriesId}`)).data;
  if (!s?.title) throw new Error(`Literotica API: no series ${seriesId}`);
  const hits = await literoticaSearchApi(s.title);
  const part = hits.find((h) => Number(h.series?.meta?.id) === Number(seriesId));
  if (!part?.url)
    throw incompleteError(
      `chapter list: series "${s.title}" parts could not be found through search`
    );
  return { slug: part.url, workCount: s.work_count || 0, title: s.title, author: s.user?.username || "" };
}

async function tocLiteroticaApi(url) {
  const u = new URL(url);
  const seriesId = u.pathname.match(/\/series\/se\/(\d+)\/?$/)?.[1];
  if (seriesId) {
    const { slug, workCount } = await litSeriesPartSlug(seriesId);
    const items = litSeriesItems((await litStory(slug)).submission);
    if (!items?.length) throw new Error("Literotica API: series has no parts");
    if (workCount && items.length !== workCount)
      throw incompleteError(
        `chapter list: series lists ${workCount} parts but only ${items.length} could be read`
      );
    return items;
  }
  const slug = u.pathname.match(/^\/s\/([^/?#]+)/)?.[1];
  if (slug) {
    const { submission } = await litStory(decodeURIComponent(slug));
    // A story in a series leads to the whole series; a single story is one
    // chapter (bodyLiterotica joins its API pages itself).
    return litSeriesItems(submission) ||
      [{ url: `${SITE}/s/${submission.url || slug}`, title: submission.title }];
  }
  return null; // author/other pages: HTML fallback decides
}

export async function tocLiterotica(url) {
  try {
    const items = await tocLiteroticaApi(url);
    if (items?.length) return items;
  } catch (e) {
    // A list known to be partial must not be swapped for a guessed one.
    if (/^Incomplete /.test(e?.message || "")) throw e;
    console.warn("[literotica] API TOC failed, HTML fallback", e?.message || e);
  }
  return tocLiteroticaHtml(url);
}

/** Book meta from the API (www HTML meta is bot-walled / generic-picked). */
export async function literoticaMeta(url) {
  const u = new URL(url);
  const seriesId = u.pathname.match(/\/series\/se\/(\d+)\/?$/)?.[1];
  if (seriesId) {
    const { slug, title, author } = await litSeriesPartSlug(seriesId);
    const { submission } = await litStory(slug);
    return {
      title: submission.series?.meta?.title || title,
      author: submission.authorname || author,
      cover: "",
      description: submission.description || "",
    };
  }
  const slug = u.pathname.match(/^\/s\/([^/?#]+)/)?.[1];
  if (!slug) return null;
  const { submission } = await litStory(decodeURIComponent(slug));
  return {
    title: submission.series?.meta?.title || submission.title,
    author: submission.authorname || submission.author?.username || "",
    cover: "",
    description: submission.description || "",
  };
}

// pageText is plain text with blank-line paragraphs and a few inline tags
// (<strong>/<em>). Escape everything, then restore the inline tags only.
export function litPageTextToHtml(text) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return String(text || "")
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b) => `<p>${esc(b)
      .replace(/&lt;(\/?(?:strong|em|b|i))&gt;/gi, "<$1>")
      .replace(/\n/g, "<br/>")}</p>`)
    .join("\n");
}

async function bodyLiteroticaApi(url) {
  const u = new URL(url);
  const slug = u.pathname.match(/^\/s\/([^/?#]+)/)?.[1];
  if (!slug) return null;
  const only = parseInt(u.searchParams.get("page"), 10) || 0;
  const first = await litStory(decodeURIComponent(slug));
  const pages = Math.max(1, first.meta?.pages_count || 1);
  // An address with ?page=N (a single story's old page list) is that page
  // alone; a plain story address holds the whole story, pages joined.
  if (only > 1) {
    if (only > pages) throw incompleteError(`chapter: page ${only} of this story could not be read`);
    const d = await litJson(`${API}/stories/${encodeURIComponent(slug)}${params({ contentPage: only })}`);
    return litPageTextToHtml(d.pageText);
  }
  const parts = [first.pageText || ""];
  const last = only === 1 ? 1 : pages;
  for (let p = 2; p <= last; p++) {
    const d = await litJson(
      `${API}/stories/${encodeURIComponent(slug)}${params({ contentPage: p })}`
    ).catch((e) => {
      throw incompleteError(`chapter: page ${p} of this story could not be read`, e);
    });
    if (!String(d.pageText || "").trim())
      throw incompleteError(`chapter: page ${p} of this story could not be read`);
    parts.push(d.pageText);
  }
  const html = litPageTextToHtml(parts.join("\n\n"));
  if (html.replace(/<[^>]+>/g, "").trim().length < 200)
    throw new Error("Literotica: chapter text came back empty");
  return html;
}

export async function bodyLiterotica(url) {
  try {
    const html = await bodyLiteroticaApi(url);
    if (html) return html;
  } catch (e) {
    if (/^Incomplete /.test(e?.message || "")) throw e;
    console.warn("[literotica] API body failed, HTML fallback", e?.message || e);
  }
  return bodyLiteroticaHtml(url);
}

// --- www HTML fallback (pre-API parser, unchanged logic) ---
// A series' chapters all sit on ONE series page (/series/se/{id-or-slug})
// inside a "Table of Contents" section; story pages (/s/{slug}) link their
// series and otherwise paginate themselves with ?page=N anchors. Page-wide
// /s/ sweeps pollute the TOC with the series URL's own ?dialog=new-story
// variant, /comments links and other stories' footer slugs, so every
// result is cleaned of those.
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

async function tocLiteroticaHtml(url) {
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
    if (seriesLink) return tocLiteroticaHtml(seriesLink.url);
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
async function bodyLiteroticaHtml(url) {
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
