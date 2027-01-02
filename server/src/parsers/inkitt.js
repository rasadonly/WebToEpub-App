// Inkitt: story reader API + premium guard (2 Jan 2027, step4a).
//
// Free stories read anonymously on prod egress (VM egress CF-walls —
// egress-dependent, prod is the evidence). Premium is real: Galatea
// (Inkitt's app) sells Points/subscription to unlock chapters and some
// stories are "partially charged" / push "continue in the app". Charged
// or app-only chapters are NEVER listed or fetched — not even with the
// env session cookie, which only answers the login fold on free chapters.
import { dedupeByUrl, linksFrom, textOf } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { blockedHosts, getJson, getText, sleep } from "../fetch/http.js";

export const INKITT_LOCKED =
  /(charged|unlock|points|galatea|continue reading in the app|continue in the app|subscription)/i;

// Body-page paywall phrases (narrower than INKITT_LOCKED: page chrome
// mentions Galatea/subscriptions on free chapters too).
export const INKITT_PAYWALL =
  /(partially charged|charged chapter|unlock (this|the) chapter|continue reading in the app|continue in the app|read (the rest|more) in the (galatea )?app|\d+\s*points to unlock|unlock with points)/i;

/** A TOC row/chapter is listable only if it is a real chapter address and
 *  nothing around it marks it charged/app-only. */
export function inkittChapterAllowed(rowHtml, chapterUrl) {
  if (!/\/stories\/\d+\/chapters\/\d+/.test(chapterUrl || "")) return false;
  return !INKITT_LOCKED.test(rowHtml || "");
}

/** Charged/app-only marker inside an API chapter object. Title/name are
 *  excluded — a chapter *called* "Points of No Return" is still free. */
export function inkittApiChapterLocked(chapter) {
  if (!chapter || typeof chapter !== "object") return false;
  for (const [key, value] of Object.entries(chapter)) {
    if (/^(name|title)$/i.test(key)) continue;
    if (value === true && /(charged|locked|premium|paid|subscription|galatea)/i.test(key)) return true;
    if (value === false && /^(free|is_free|isFree)$/i.test(key)) return true;
    if (typeof value === "number" && value > 0 && /(price|points|cost)/i.test(key)) return true;
    if (typeof value === "string" && INKITT_LOCKED.test(value)) return true;
  }
  return false;
}

function inkittStoryId(url) {
  return String(url || "").match(/stories\/(?:[^\/]+\/)?(\d+)/)?.[1] ||
    String(url || "").match(/story\/(\d+)/)?.[1] || null;
}

function withExcluded(items, excluded) {
  if (excluded > 0) {
    console.warn(`[inkitt] excluded ${excluded} charged/app-only chapter(s) from the list`);
    Object.defineProperty(items, "excludedCount", { value: excluded });
  }
  return items;
}

function allLockedError() {
  return Object.assign(
    new Error("Inkitt: every chapter of this story is charged or app-only — unsupported"),
    { restricted: true, lockedChapter: true }
  );
}

// --- Inkitt: story reader API ---
export async function tocInkitt(url) {
  const storyId = inkittStoryId(url);
  if (!storyId) return [];

  try {
    const json = await getJson(`https://www.inkitt.com/api/stories/${storyId}`);
    const chapters = json?.chapters || [];
    if (chapters.length) {
      const free = chapters.filter((c) => !inkittApiChapterLocked(c));
      if (!free.length) throw allLockedError();
      return withExcluded(free.map((c) => {
        const n = c.chapter_number || chapters.indexOf(c) + 1;
        return {
          url: `https://www.inkitt.com/stories/${storyId}/chapters/${n}`,
          title: c.name || c.title || `Chapter ${n}`,
        };
      }), chapters.length - free.length);
    }
  } catch (e) {
    if (e?.restricted) throw e;
    /* fall through to the story page */
  }

  // Fallback: scrape the story landing page, dropping charged/app-only rows.
  const html = await getText(`https://www.inkitt.com/stories/${storyId}`);
  const doc = parseHtml(html);
  const items = [];
  let excluded = 0;
  for (const a of doc.querySelectorAll('a[href*="/chapters/"]')) {
    const href = absoluteUrl(`https://www.inkitt.com/stories/${storyId}`, a.getAttribute("href"));
    const row = a.closest?.("li, tr") || a.parentElement;
    const rowHtml = row?.innerHTML || a.innerHTML || "";
    if (!inkittChapterAllowed(rowHtml, href)) { excluded++; continue; }
    items.push({ url: href, title: textOf(a) });
  }
  const deduped = dedupeByUrl(items);
  if (!deduped.length && excluded > 0) throw allLockedError();
  return withExcluded(deduped, excluded);
}

// Generic meta picked the nav link "Author Subscriptions" as the author
// (step0 evidence). Meta comes from the story API first, then author-
// specific selectors only, with nav junk rejected outright.
const INKITT_AUTHOR_JUNK = /^(author subscriptions|subscriptions|author|authors|follow|following)$/i;

export async function inkittMeta(url) {
  const storyId = inkittStoryId(url);
  if (!storyId) return null;
  try {
    const json = await getJson(`https://www.inkitt.com/api/stories/${storyId}`);
    const s = json?.story || json || {};
    const author = [s.author?.name, s.author?.username, s.author_name, s.user?.name,
      s.user?.username, typeof s.author === "string" ? s.author : ""]
      .find((v) => typeof v === "string" && v.trim() && !INKITT_AUTHOR_JUNK.test(v.trim())) || "";
    const title = s.title || s.name || "";
    if (title) {
      return {
        title,
        author: author.trim(),
        cover: s.cover || s.cover_url || s.image || "",
        description: String(s.description || s.summary || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
      };
    }
  } catch { /* HTML below */ }
  const html = await getText(`https://www.inkitt.com/stories/${storyId}`);
  const doc = parseHtml(html);
  const pick = (sels) => {
    for (const sel of sels) {
      const el = doc.querySelector(sel);
      const v = (el?.getAttribute?.("content") || textOf(el) || "").trim();
      if (v && !INKITT_AUTHOR_JUNK.test(v)) return v;
    }
    return "";
  };
  const title = pick(['meta[property="og:title"]', "h1"]);
  if (!title) return null;
  return {
    title,
    author: pick(['a[href*="/authors/"]', ".author-name", '[itemprop="author"]', 'a[href*="/users/"]']),
    cover: doc.querySelector('meta[property="og:image"]')?.getAttribute("content") || "",
    description: doc.querySelector('meta[property="og:description"]')?.getAttribute("content") || "",
  };
}

const CHAPTER_TEXT = "#chapterText, .story-page-text, .story-body, article";

export async function bodyInkitt(url) {
  // Inkitt only serves the first few chapters anonymously; the rest come back
  // with an empty `#chapterText` inside a `story-page-text_folded` wrapper.
  // The logged-in cookie unlocks them, but public CORS proxies strip Cookie
  // headers — so retry (direct fetch carries the cookie) before giving up.
  // The chapter API is keyed by a site-wide chapter id, not by the number in
  // the URL, so it is only used when the page's chapter text is marked with that id.
  // Charged/app-only chapters are different: a paywall interstitial is
  // refused at once, cookie or not — premium is never fetched.
  const attempts = 4;
  let last = "";
  let gated = false;
  let loadError = null;
  for (let i = 0; i < attempts; i++) {
    let html = "";
    try {
      html = await getText(url);
    } catch (e) {
      loadError = e;
      await sleep(800 * (i + 1));
      continue;
    }
    const doc = parseHtml(html);
    let content = extractWithSelector(doc, CHAPTER_TEXT);
    let text = (content || "").replace(/<[^>]+>/g, "").trim();

    // Premium backstop: thin text + a paywall phrase = charged/app-only.
    // Phrases, not bare words: a login-folded free chapter page still
    // carries Galatea/subscription promos in its chrome, and that fold
    // must keep retrying with the cookie. A full free chapter passes
    // regardless — the marker only counts when the chapter did not load.
    if (text.length < 50 && INKITT_PAYWALL.test(html)) {
      throw Object.assign(
        new Error("Inkitt: this chapter is charged or app-only — unsupported"),
        { lockedChapter: true }
      );
    }

    // If blank/gated, try the chapter API fallback
    if (text.length < 50) {
      const chapterId = doc.querySelector(CHAPTER_TEXT)?.closest("[data-chapter-id]")?.getAttribute("data-chapter-id");
      if (/^\d+$/.test(chapterId || "")) {
        try {
          const apiJson = await getJson(`https://www.inkitt.com/api/chapters/${chapterId}`);
          const apiContent = apiJson?.chapter?.text || apiJson?.text || "";
          if (apiContent.length > 50 && !inkittApiChapterLocked(apiJson?.chapter || apiJson)) {
             content = apiContent.split('\n').map(p => `<p>${p}</p>`).join('');
             text = apiContent;
          }
        } catch {}
      }
    }

    if (text.length > 50) return content;
    last = text ? content : last;
    gated = /story-page-text_folded/.test(html) || text.includes("Writers Write") || text.includes("Galatea app");

    if (gated) {
      // Gated response — the cookie didn't reach the origin or was ignored.
      blockedHosts.delete(new URL(url).hostname);
      await sleep(1500 * (i + 1));
      continue;
    }
    await sleep(800 * (i + 1));
  }
  if (gated) throw Object.assign(new Error("Inkitt: this chapter is not available without an account"), { lockedChapter: true });
  if (!last && loadError) throw loadError;
  return last;
}
