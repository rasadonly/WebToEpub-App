// Books kept as a category or tag of a WordPress blog, or as a label of a
// Blogger blog. The archive page shows a few posts at a time, in the theme's
// own markup; the blog's own feed gives every post, with its date.
// A table-of-contents page of such a blog is an ordinary page whose own text
// links to the chapters; menus, recent posts and comments around it do not count.
import { CHAPTERISH_RE, chapterNumber, collectTocLinks, hiddenTocLinks, sortChapterLinks, tocPages } from "../fetch/generic.js";
import { expectedCount } from "../fetch/genericToc.js";
import { parseHtml, plainText } from "../fetch/html.js";
import { fetchPagesComplete, getJson, getText, tocPaginated } from "../fetch/http.js";

const WPCOM = "https://public-api.wordpress.com/wp/v2/sites/";

/** Oldest first; a blog that was moved can carry its dates backwards. */
function inReadingOrder(posts) {
  const seen = new Set();
  const items = posts
    .filter((p) => p.url && !seen.has(p.url) && seen.add(p.url))
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(({ url, title }) => ({ url, title }));
  const numbers = items.map(chapterNumber).filter((n) => n !== null);
  const steps = numbers.slice(1).map((n, i) => Math.sign(n - numbers[i]));
  const falls = steps.filter((s) => s < 0).length;
  return falls > steps.length / 2 ? items.reverse() : items;
}

async function wordpressArchive(url, taxonomy, slug) {
  const { origin, hostname } = new URL(url);
  const apis = [`${WPCOM}${hostname}`];
  if (!hostname.endsWith(".wordpress.com")) apis.unshift(`${origin}/wp-json/wp/v2`);
  for (const api of apis) {
    let terms;
    try {
      terms = await getJson(`${api}/${taxonomy}?slug=${slug}&_fields=id,count`, 8000);
      if (Array.isArray(terms) && !terms.length) { // some blogs find a name only in the full list
        const all = await getJson(`${api}/${taxonomy}?per_page=100&orderby=count&order=desc&_fields=id,count,slug`, 8000);
        terms = (Array.isArray(all) ? all : []).filter((term) => term.slug.toLowerCase() === slug.toLowerCase());
      }
      if (!Array.isArray(terms) || !terms.length) continue;
      // Volumes can be categories inside the book's own one.
      if (taxonomy === "categories") {
        const inside = await getJson(`${api}/categories?parent=${terms[0].id}&per_page=100&_fields=id,count`, 8000);
        if (Array.isArray(inside)) terms = [terms[0], ...inside];
      }
    } catch {
      continue; // no such list here: try the next one
    }
    const pages = terms.flatMap(({ id, count }) => Array.from({ length: Math.ceil(count / 100) }, (_, i) =>
      `${api}/posts?${taxonomy}=${id}&per_page=100&page=${i + 1}&orderby=date&order=asc&_fields=link,title,date,slug`));
    const firstPosts = pages.length ? await getJson(pages[0]) : [];
    const posts = pages.length ? await tocPaginated({
      host: hostname, firstItems: (firstPosts || []).map((post) => ({ ...post, url: post.link })),
      totalPages: pages.length, concurrency: 4,
      loadPage: (p) => getJson(pages[p - 1]),
      collect: (list) => ({ rawCount: (list || []).length,
        items: (list || []).map((post) => ({ ...post, url: post.link })) }),
      dedupe: false,
    }) : [];
    if (posts.length) {
      return inReadingOrder(posts.map((p) => ({ url: p.link, title: plainText(p.title?.rendered) || p.slug, date: p.date || "" })));
    }
  }
  return [];
}

async function bloggerLabel(url, label) {
  const feed = `${new URL(url).origin}/feeds/posts/summary/-/${label}?alt=json&orderby=published&max-results=150&start-index=`;
  const posts = [];
  // Blogger may send fewer posts than asked for, so go on from what came.
  for (let from = 1; ;) {
    const [page] = await fetchPagesComplete([from], 1, (at) => getJson(feed + at));
    const entries = page.feed?.entry || [];
    for (const e of entries) {
      posts.push({
        url: e.link?.find((l) => l.rel === "alternate")?.href,
        title: plainText(e.title?.$t),
        date: new Date(e.published?.$t || 0).toISOString(),
      });
    }
    from += entries.length;
    if (!entries.length || from > Number(page.feed?.openSearch$totalResults?.$t || 0)) break;
  }
  return inReadingOrder(posts);
}

const ARCHIVE = /\/(category|tag)\/(.+?)(?:\/page\/\d+)?\/?$/;

/** The posts of a blog's category, tag or label page; [] for any other page. */
export async function tocBlogArchive(url) {
  const { pathname } = new URL(url);
  const label = pathname.match(/^\/search\/label\/([^/]+)/)?.[1];
  if (label) return bloggerLabel(url, label);
  const [, kind, path] = pathname.match(ARCHIVE) || [];
  if (!path) return [];
  return wordpressArchive(url, kind === "tag" ? "tags" : "categories", path.split("/").pop());
}

const PAGE_TEXT = [".entry-content", ".post-body", ".wp-block-post-content", ".post-content", ".page-content", "article", "main"];
const AROUND_TEXT = ".sharedaddy, #jp-post-flair, .jp-relatedposts, nav, aside, footer, #comments, .comments, .comments-area, .widget:not(.Blog)";
const THEME_LIST = ".story__chapters, .eplister, .wp-manga-chapter, #chapterlist"; // read by genericToc
const DATED_POST = /\/(?:19|20)\d\d\/\d\d?\/(?:\d\d?\/)?[^/]+/; // the address of a blog post
const MENU_LINK = /^\W*(?:home|index|toc|table of contents|all novels.*|(?:previous|prev|next)(?: (?:chapter|page|post))?)\W*$/i;
const SITE_SECTION = /\/(?:genres?|(?:novel-)?tags?|(?:novel-)?genre|library|authors?)(?:\/|\?|$)|[?&](?:status|genre|sort)=/i;
const pageOf = (u) => u.split(/[?#]/)[0].replace(/\/$/, "");

/** The chapters linked from the text of a blog's contents page; [] when the
 *  page is not from a blog, or its text is not such a list. */
export async function tocBlogPage(url) {
  const { pathname } = new URL(url);
  if (ARCHIVE.test(pathname) || pathname.startsWith("/search/")) return []; // shows only the latest posts
  let html = await getText(url);
  if (!/wp-content|wp-includes|\bblogger\b|wordpress/i.test(html)) return [];
  let doc = parseHtml(html);
  // A mobile address (?m=1) can serve a template without the chapter list;
  // the plain address is the same page with its list.
  if (/[?&]m=1(?:&|$)/.test(url) && !chaptersInText(parseHtml(html), url).length) {
    try {
      const plain = await getText(url.replace(/([?&])m=1&?/, "$1").replace(/[?&]$/, ""));
      if (/wp-content|wp-includes|\bblogger\b|wordpress/i.test(plain)) { html = plain; doc = parseHtml(plain); }
    } catch { /* keep the mobile page */ }
  }
  // Novel sites run on WordPress too. A list with pages of its own, or one that
  // jumps from the first chapters to the latest, is not a blogger's contents
  // page: genericToc reads the whole of it.
  if (tocPages(doc, url).some((p) => p.linked)) return [];
  const items = chaptersInText(doc, url);
  if (expectedCount(items)) return [];
  // Where the chapters live below the book's address, other links are not of it.
  const inside = items.filter((i) => pageOf(i.url).startsWith(`${pageOf(url)}/`));
  if (inside.length >= items.length * 0.4 && inside.length >= 3) return inside;
  return items.filter((i) => !SITE_SECTION.test(i.url));
}

/** The chapters linked from the text of a parsed contents page. */
export function chaptersInText(doc, url) {
  if (doc.querySelector(THEME_LIST)) return [];
  for (const el of doc.querySelectorAll(AROUND_TEXT)) el.remove();
  for (const text of PAGE_TEXT) {
    // Several posts with links are a front page, not one book's page.
    const counts = [...doc.querySelectorAll(text)].map((el) => el.querySelectorAll("a[href], [data-url], [data-href], [data-link], [onclick]").length);
    if (Math.max(0, ...counts) < counts.reduce((sum, n) => sum + n, 0) * 0.8) continue;
    const seen = new Set();
    // Some contents pages keep chapters in rows a script turns into links
    // (data-url/data-href/onclick); scheduled or locked rows stay out.
    const rows = hiddenTocLinks(doc, url, text);
    const links = [...collectTocLinks(doc, url, [`${text} a[href]`]), ...rows]
      .map((i) => ({ ...i, url: i.url.replace(/([?&])m=1&/, "$1").replace(/[?&]m=1$/, "") }))
      .filter(({ url: u, title }) =>
      title && !MENU_LINK.test(title) && !/[?&](?:share|replytocom)=|\/wp-content\/|\/search\/label\/|\.(?:png|jpe?g|gif|webp|pdf|epub)$/i.test(u)
      && !`${pageOf(url)}/`.startsWith(`${pageOf(u)}/`) // the page itself, or one above it
      && !seen.has(pageOf(u)) && seen.add(pageOf(u)));
    const isPost = (i) => DATED_POST.test(new URL(i.url).pathname);
    const isChapter = (i) => CHAPTERISH_RE.test(i.url) || CHAPTERISH_RE.test(i.title) || chapterNumber(i) !== null || /^\W*\d/.test(i.title);
    // Where chapters are blog posts, a link to another page is one only by name.
    const items = links.filter(isPost).length >= links.length / 2 ? links.filter((i) => isPost(i) || isChapter(i)) : links;
    const chapters = items.filter(isChapter);
    if (items.length >= 5 && chapters.length >= items.length * 0.6) return sortChapterLinks(items);
  }
  return [];
}
