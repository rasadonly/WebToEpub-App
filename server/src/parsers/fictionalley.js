// FictionAlley Archive (fictionalley-archive.org): free, no-login fanfic
// archive. A story is a set of static files in the author's directory:
// the base file (…/authors/barb/HPATPS.html) is an index linking every
// chapter file (HPATPS01.html …), and each chapter file carries the same
// chapter dropdown. A one-chapter story has no index: its base address
// redirects to the single chapter file (relief.html → relief01a.html,
// TC.html → TC01.html) and that page links no siblings.
//
// Verified 2 Jan 2027 (step0 confirmed-broken): both single-chapter
// stories emitted an empty TOC, complete=true — the old parser threw
// "no chapter files", the fetcher swallowed it and fell through to an
// empty generic list. A pasted chapter file of a multi-chapter story
// (HPATPS05.html) failed the same way, because no sibling starts with
// the full chapter slug. Both are handled below; the page itself is
// the only fetch, so this stays one bounded request.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

const STORY_FILE = /^(\/authors\/[^/]+)\/([^/]+)\.html$/;

/** Chapter files of `base` linked from the page, in chapter order. */
function chapterFiles(doc, url, dir, base) {
  const out = [];
  const byUrl = new Map();
  doc.querySelectorAll("a[href]").forEach((a) => {
    if ((a.getAttribute("href") || "").startsWith("#")) return; // "#content" skip link is this page
    const href = absoluteUrl(url, a.getAttribute("href") || "").split("#")[0];
    let hm;
    try {
      hm = new URL(href).pathname.match(STORY_FILE);
    } catch {
      return;
    }
    if (!hm || hm[1] !== dir || hm[2] === base || !hm[2].startsWith(base)) return;
    const title = textOf(a) || hm[2];
    const seen = byUrl.get(href);
    if (seen) {
      // A chapter page links Previous/Next before its dropdown, so the
      // first title for a file can be a nav label; the dropdown's own
      // chapter title wins when it arrives.
      if (/^(?:index|previous chapter|next chapter)$/i.test(seen.title)) seen.title = title;
      return;
    }
    const num = Number((hm[2].slice(base.length).match(/(\d+)/) || [])[1] || 0);
    const item = { url: href, title, _num: num, _name: hm[2] };
    byUrl.set(href, item);
    out.push(item);
  });
  // A chapter page's dropdown is a <select> of file stems, not links
  // (option value="HPATPS01" >Chapter 01 - …), repeated top and bottom.
  // An option with no title is a stub the index also omits — skip it.
  doc.querySelectorAll("select option[value]").forEach((o) => {
    const name = o.getAttribute("value") || "";
    const title = textOf(o);
    if (!title || name === base || !name.startsWith(base) || /[^A-Za-z0-9_-]/.test(name)) return;
    const href = `${new URL(url).origin}${dir}/${name}.html`;
    const seen = byUrl.get(href);
    if (seen) {
      if (/^(?:index|previous chapter|next chapter)$/i.test(seen.title)) seen.title = title;
      return;
    }
    const num = Number((name.slice(base.length).match(/(\d+)/) || [])[1] || 0);
    const item = { url: href, title, _num: num, _name: name };
    byUrl.set(href, item);
    out.push(item);
  });
  // The author's other stories can share the prefix (DEMO, DEMONS01): when this
  // story's files continue with a number, drop those that continue with letters.
  const rest = (c) => c._name.slice(base.length);
  const chapters = out.some((c) => /^[^a-z]?\d/i.test(rest(c)))
    ? out.filter((c) => !/^[a-z]+.*\d/i.test(rest(c)))
    : out;
  chapters.sort((x, y) => x._num - y._num || x._name.localeCompare(y._name));
  return chapters.map(({ url: u, title }) => ({ url: u, title }));
}

export async function tocFictionalley(url) {
  const u = new URL(url);
  const m = u.pathname.match(STORY_FILE);
  if (!m) throw new Error("FictionAlley: no story file in URL");
  const dir = m[1];
  const slug = m[2];
  const doc = parseHtml(await getText(url));

  // Index page: the story's own files, as before.
  const chapters = chapterFiles(doc, url, dir, slug);
  if (chapters.length) return chapters;

  // Pasted chapter file (HPATPS05, DEMO01a): strip the chapter suffix
  // and read the dropdown this page carries. Only trusted when the page
  // really links at least two files of that base and one of them is
  // this very file — a story slug that merely ends in a digit (H2O)
  // links no such set and falls through instead of inventing a book.
  const base = slug.replace(/\d+[a-z]?$/i, "");
  if (base && base !== slug) {
    const siblings = chapterFiles(doc, url, dir, base);
    const self = `${u.origin}${dir}/${slug}.html`;
    if (siblings.length >= 2 && siblings.some((c) => c.url === self)) return siblings;
  }

  // One-chapter story: the base address redirected here (or this file
  // was pasted directly) and the prose is on this page. Ship it as a
  // one-chapter book instead of an empty TOC. The metadata card alone
  // is a few hundred characters; a real chapter is far longer, so a
  // short page still errors honestly below.
  const main = doc.querySelector("main#content");
  if (main && textOf(main).length >= 800) {
    const title =
      textOf(doc.querySelector("h1")) ||
      textOf(doc.querySelector("title")).split(" - ")[0].trim() ||
      slug;
    return [{ url, title }];
  }
  throw new Error("FictionAlley: no chapter files found");
}
