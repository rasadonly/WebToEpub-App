// Hollywood Novels (hollywoodnovels.blogspot.com, Blogger): each book
// is a Blogger label and every chapter is a dated post under it. The
// generic path had no parser for the host, so a pasted chapter post
// swept the sidebar "Novels" menu (22 links to other books) and failed
// incomplete against an invented total (step0, 2 Jan 2027: both
// Chapter-1 posts emitted 22, first chapter of another book).
//
// Route (verified live 2 Jan 2027): a chapter post names its book in
// its byline label (…/search/label/The%20Fox%20of%20France — the
// sidebar also links a label, so only .byline.post-labels counts), a
// /p/<book>.html contents page links the chapters (its list goes stale:
// 22 of 708), and the Blogger summary feed for the label gives every
// public post (The Fox of France 548, I Pioneered Scientific Magic
// 708, published-date order = chapter order). Patreon early-access
// chapters are not Blogger posts, so the feed is exactly the free
// book; the Patreon upsell tail in each post body is stripped below.
import { absoluteUrl, parseHtml, plainText } from "../fetch/html.js";
import { incompleteError, smartGetText } from "../fetch/http.js";

const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);
const pageOf = (u) => String(u || "").split(/[?#]/)[0].replace(/\/$/, "");

/** The book label a page names: a /search/label/… address itself, or
 *  the byline label of a chapter post. "" when the page names none. */
export function hollywoodLabel(html, url) {
  const { pathname } = new URL(url);
  const fromPath = pathname.match(/^\/search\/label\/([^/]+)/)?.[1];
  if (fromPath) {
    try {
      return decodeURIComponent(fromPath);
    } catch {
      return fromPath;
    }
  }
  const a = parseHtml(html).querySelector(".byline.post-labels a[href*='/search/label/']");
  const href = a?.getAttribute("href") || "";
  const m = href.match(/\/search\/label\/([^/?#]+)/);
  if (!m) return "";
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

const chapterNum = (title) => {
  const m = String(title || "").match(/chapter\s*(\d+(?:\.\d+)?)/i);
  return m ? Number(m[1]) : null;
};

/** Every public post under the label, oldest first. The feed answers
 *  newest first and may send fewer than asked, so page from what came;
 *  a failed later page is an incomplete list, never a short book. */
async function labelChapters(origin, label) {
  const posts = [];
  for (let from = 1; ;) {
    const feed = `${origin}/feeds/posts/summary/-/${encodeURIComponent(label)}` +
      `?alt=json&orderby=published&max-results=150&start-index=${from}`;
    let page;
    try {
      page = JSON.parse(await smartGetText(feed, 10000, 25000));
    } catch (e) {
      if (posts.length) throw incompleteError("chapter list: a feed page could not be loaded", e);
      throw e;
    }
    const entries = page.feed?.entry || [];
    for (const e of entries) {
      posts.push({
        url: e.link?.find((l) => l.rel === "alternate")?.href || "",
        title: plainText(e.title?.$t),
        date: e.published?.$t || "",
      });
    }
    from += entries.length;
    if (!entries.length || from > Number(page.feed?.openSearch$totalResults?.$t || 0)) break;
  }
  const seen = new Set();
  const items = posts
    .filter((p) => p.url && !seen.has(pageOf(p.url)) && seen.add(pageOf(p.url)))
    .sort((a, b) => a.date.localeCompare(b.date));
  // A blog that was moved can carry its dates backwards (blogarchive.js
  // rule): if chapter numbers mostly fall in date order, read reversed.
  const numbers = items.map((p) => chapterNum(p.title)).filter((n) => n !== null);
  const steps = numbers.slice(1).map((n, i) => Math.sign(n - numbers[i]));
  if (steps.filter((s) => s < 0).length > steps.length / 2) items.reverse();
  return items.map(({ url, title }) => ({ url, title }));
}

/** The book label for any book address, plus the page HTML when one
 *  was fetched to find it (meta reuses its og:image). */
async function resolveLabel(url) {
  const { pathname } = new URL(url);
  const fromPath = hollywoodLabel("", url);
  if (fromPath) return { label: fromPath, html: "" };
  const html = await smartGetText(url, 10000, 25000);
  let label = hollywoodLabel(html, url);
  if (!label && pathname.startsWith("/p/")) {
    // Contents page: no byline, and its own chapter list goes stale.
    // Its first chapter post names the book label exactly.
    const first = parseHtml(html)
      .querySelector(".post-body a[href*='.html']")
      ?.getAttribute("href");
    if (first) {
      const chapterUrl = absoluteUrl(url, first);
      label = hollywoodLabel(await smartGetText(chapterUrl, 10000, 25000), chapterUrl);
    }
  }
  return { label, html };
}

export async function tocHollywoodNovels(url) {
  const { origin } = new URL(url);
  const { label } = await resolveLabel(url);
  if (!label) {
    // Bounded and honest: the homepage / a search page is not a book,
    // and falling through to the generic sweep is what invented the
    // 22-chapter sidebar book. `restricted` stops that fallback.
    const err = new Error(
      "Hollywood Novels: paste a book's label page, its contents page, or any chapter of the book — that address does not name a book."
    );
    err.restricted = true;
    throw err;
  }
  const items = await labelChapters(origin, label);
  if (!items.length) throw new Error(`Hollywood Novels: no chapters found under "${label}"`);
  return items;
}

export async function bodyHollywoodNovels(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 10000, 25000));
  const body = doc.querySelector(".post-body.entry-content, .post-body");
  if (!body) throw new Error("Hollywood Novels: chapter text not found");
  // The post ends with a Next Chapter link, then the Patreon/Ko-fi
  // upsell. Cut everything from that tail on; premium chapters live
  // on Patreon and are never part of the free book.
  for (const el of [...body.children]) {
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (/^(?:next chapter|previous chapter)\b/i.test(text) ||
        /as a cherished member of our patreon|patreon community/i.test(text)) {
      let node = el;
      while (node) {
        const next = node.nextElementSibling;
        node.remove();
        node = next;
      }
      break;
    }
  }
  body.querySelectorAll("script, style, iframe, a[href*='patreon.com'], a[href*='ko-fi.com']")
    .forEach((n) => n.remove());
  const html = body.innerHTML;
  if (textLen(html) < 20) throw new Error("Hollywood Novels: chapter text not found");
  return html;
}

/** Book meta: the label is the book's title (a chapter post titles
 *  itself "Chapter 1: …", a label page "Hollywood Novels"). */
export async function hollywoodNovelsMeta(url) {
  const { label, html } = await resolveLabel(url);
  if (!label) return null;
  const doc = html ? parseHtml(html) : null;
  const cover = doc?.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
  const description = new URL(url).pathname.startsWith("/p/")
    ? doc?.querySelector('meta[property="og:description"]')?.getAttribute("content") || ""
    : "";
  return { title: label, author: "", cover, description };
}
