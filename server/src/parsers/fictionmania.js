// Fictionmania: no per-story TOC and no next/part links — chapters are
// separate storyIDs. One URL = one chapter; body is a single <pre> on
// readtextstory.html. The other story addresses are traps (verified
// 2 Jan 2027): readhtmlstory.html for a text-format story and
// details.html are stubs with no <pre> (the "Server Error", 109-char
// chapter), readststory.html has no title, and plain http:// hangs.
// Canonicalise every story address to https readtextstory, fetch it
// bounded, and refuse a page with no story text instead of shipping the
// stub as a chapter.
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

export function fictionmaniaStoryUrl(url) {
  const u = new URL(url);
  const storyID = u.searchParams.get("storyID");
  if (!storyID || !/^\d+$/.test(storyID)) {
    throw Object.assign(
      new Error("FictionMania: that link has no story id — paste a story link (…/stories/readtextstory.html?storyID=…)"),
      { restricted: true }
    );
  }
  return `https://fictionmania.tv/stories/readtextstory.html?storyID=${storyID}`;
}

const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);

async function fetchStory(url) {
  const storyUrl = fictionmaniaStoryUrl(url);
  const html = await smartGetText(storyUrl, 10000, 30000);
  const doc = parseHtml(html);
  const body = extractWithSelector(doc, "pre");
  if (textLen(body) < 100) {
    // A dead/unknown storyID answers HTTP 200 with a short error page;
    // restricted stops the generic fallback re-churning it into a
    // one-chapter "book" made of the error text.
    throw Object.assign(
      new Error("FictionMania returned no story text for that link (its server error page) — the story may be gone; check the link and try again."),
      { restricted: true }
    );
  }
  return { storyUrl, doc, body };
}

export async function tocFictionmania(url) {
  const { storyUrl, doc } = await fetchStory(url);
  const title =
    (doc.querySelector("title")?.textContent || "")
      .replace(/^FictionMania Story:\s*/i, "")
      .replace(/\s+/g, " ")
      .trim() || "Story";
  return [{ url: storyUrl, title }];
}

export async function bodyFictionmania(chapterUrl) {
  return (await fetchStory(chapterUrl)).body;
}
