// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom } from "../fetch/generic.js";
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { blockedHosts, getJson, getText, sleep } from "../fetch/http.js";

// --- Inkitt: story reader API ---
export async function tocInkitt(url) {
  const storyId = url.match(/stories\/(?:[^\/]+\/)?(\d+)/)?.[1] ||
    url.match(/stories\/(\d+)/)?.[1] ||
    url.match(/story\/(\d+)/)?.[1];
  if (!storyId) return [];

  try {
    const json = await getJson(`https://www.inkitt.com/api/stories/${storyId}`);
    const chapters = json?.chapters || [];
    if (chapters.length) {
      return chapters.map((c, i) => ({
        url: `https://www.inkitt.com/stories/${storyId}/chapters/${c.chapter_number || i + 1}`,
        title: c.name || c.title || `Chapter ${c.chapter_number || i + 1}`,
      }));
    }
  } catch {}

  // Fallback: scrape the story landing page
  const html = await getText(`https://www.inkitt.com/stories/${storyId}`);
  const items = linksFrom(html, `https://www.inkitt.com/stories/${storyId}`, 'a[href*="/chapters/"]');
  return dedupeByUrl(items);
}

const CHAPTER_TEXT = "#chapterText, .story-page-text, .story-body, article";

export async function bodyInkitt(url) {
  // Inkitt only serves the first few chapters anonymously; the rest come back
  // with an empty `#chapterText` inside a `story-page-text_folded` wrapper.
  // The logged-in cookie unlocks them, but public CORS proxies strip Cookie
  // headers — so retry (direct fetch carries the cookie) before giving up.
  // The chapter API is keyed by a site-wide chapter id, not by the number in
  // the URL, so it is only used when the page's chapter text is marked with that id.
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

    // If blank/gated, try the chapter API fallback
    if (text.length < 50) {
      const chapterId = doc.querySelector(CHAPTER_TEXT)?.closest("[data-chapter-id]")?.getAttribute("data-chapter-id");
      if (/^\d+$/.test(chapterId || "")) {
        try {
          const apiJson = await getJson(`https://www.inkitt.com/api/chapters/${chapterId}`);
          const apiContent = apiJson?.chapter?.text || apiJson?.text || "";
          if (apiContent.length > 50) {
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
