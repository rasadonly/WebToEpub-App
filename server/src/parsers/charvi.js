// Charvi Novel (charvi-novel.blogspot.com, Blogger): a novel page is a
// post whose chapter list is rendered by script — clwd.run('<book title>')
// fills #clwd from the Blogger feed for the label named exactly after the
// book. The generic path saw no chapter links on the novel page and
// returned the page itself as a one-chapter book (verified 2 Jan 2027:
// "The Vicious Supporting Female Character of the Apocalypse" = 5 chapter
// posts + the novel post under its label). Read that same feed here:
// chapter posts carry the "Chapter" label, the novel post carries
// "Series" and is not a chapter. Chapter prose is .post-body.
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { incompleteError, smartGetText } from "../fetch/http.js";

const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);
const pageOf = (u) => String(u || "").split(/[?#]/)[0].replace(/\/$/, "");

/** The book-label a page names: clwd.run('…') on a novel page, the label
 *  of a /search/label/… address, else the longest label link on a chapter
 *  post (its other labels are short genre tags). */
export function charviLabel(html, url) {
  const { pathname } = new URL(url);
  const fromPath = pathname.match(/^\/search\/label\/([^/]+)/)?.[1];
  if (fromPath) return decodeURIComponent(fromPath);
  const run = String(html || "").match(/clwd\.run\(\s*(['"])((?:\\.|(?!\1).)*)\1\s*\)/);
  if (run) return run[2].replace(/\\(['"\\])/g, "$1").trim();
  const labels = [...parseHtml(html).querySelectorAll('a[href*="/search/label/"]')]
    .map((a) => {
      try {
        return decodeURIComponent(new URL(a.getAttribute("href"), url).pathname.split("/search/label/")[1] || "");
      } catch {
        return "";
      }
    })
    .filter((label) => label.length > 15 && /\s/.test(label));
  return labels.sort((a, b) => b.length - a.length)[0] || "";
}

const chapterNum = (title) => {
  const m = String(title || "").match(/chapter\s*(\d+(?:\.\d+)?)/i);
  return m ? Number(m[1]) : null;
};

export async function tocCharvi(url) {
  const origin = new URL(url).origin;
  let label = charviLabel("", url);
  if (!label) label = charviLabel(await smartGetText(url, 10000, 25000), url);
  if (!label) throw new Error("Charvi Novel: no book label found on that page");
  const posts = [];
  // Blogger may send fewer posts than asked for, so page from what came;
  // a failed later page is an incomplete list, never a short book.
  for (let from = 1; ;) {
    const feed = `${origin}/feeds/posts/summary/-/${encodeURIComponent(label)}` +
      `?alt=json&max-results=150&start-index=${from}`;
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
        title: (e.title?.$t || "").trim(),
        labels: (e.category || []).map((c) => c.term),
        date: e.published?.$t || "",
      });
    }
    from += entries.length;
    if (!entries.length || from > Number(page.feed?.openSearch$totalResults?.$t || 0)) break;
  }
  const seen = new Set();
  const items = posts
    .filter((p) => p.url && !seen.has(pageOf(p.url)) && seen.add(pageOf(p.url)))
    // The novel post itself (Series, no Chapter label) is not a chapter.
    .filter((p) => p.labels.includes("Chapter") || chapterNum(p.title) !== null)
    .sort((a, b) => {
      const [na, nb] = [chapterNum(a.title), chapterNum(b.title)];
      if (na !== null && nb !== null && na !== nb) return na - nb;
      return a.date.localeCompare(b.date);
    })
    .map(({ url: u, title }) => ({ url: u, title }));
  if (!items.length) throw new Error(`Charvi Novel: no chapters found under "${label}"`);
  return items;
}

export async function bodyCharvi(chapterUrl) {
  const html = extractWithSelector(
    parseHtml(await smartGetText(chapterUrl, 10000, 25000)),
    ".post-body, article"
  );
  if (textLen(html) < 20) throw new Error("Charvi Novel: chapter text not found");
  return html;
}
