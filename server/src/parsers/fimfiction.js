// Fimfiction: server TOC from the public story API (2 Jan 2027, step4a).
//
// Story/chapter HTML is Cloudflare-walled from datacenter egress, but
// GET https://www.fimfiction.net/api/story.php?story=<id> answers JSON
// (title, author, content_rating, chapters[{id,title,words,link}]) with no
// account. There is no chapter-content API, so chapter bodies stay on the
// browser route; bodyFimfiction below is the server attempt for when the
// HTML route answers (and the mature-rating backstop for direct pastes).
//
// Premium/login exclusion: no paid chapters, but mature-rated stories may
// require login/age gate — they are refused whole (restricted), never
// listed, never fetched, on TOC, meta and body alike.
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { getJson, getText, incompleteError } from "../fetch/http.js";

const API = "https://www.fimfiction.net/api/story.php";

/** Story id from any fimfiction story/chapter URL (/story/<id>/...). */
export function fimfictionStoryId(url) {
  return String(url || "").match(/fimfiction\.net\/story\/(\d+)/)?.[1] || null;
}

export function fimfictionIsMature(story) {
  const text = String(story?.content_rating_text || "");
  if (text) return /mature|adult/i.test(text);
  // Numeric rating only when the text is missing (1 = Teen, verified live;
  // 2+ is the mature band above it).
  return Number(story?.content_rating) >= 2;
}

function matureError() {
  return Object.assign(
    new Error("Fimfiction: this story is mature-rated and may require an account — unsupported"),
    { restricted: true, lockedChapter: true }
  );
}

// Rating cache so a whole book's chapter bodies don't each re-ask the API;
// the TOC call that starts a job fills it. Bounded + short-lived.
const ratingCache = new Map(); // storyId -> { mature, at }
const RATING_TTL_MS = 30 * 60 * 1000;

async function fimfictionStory(storyId) {
  const d = await getJson(`${API}?story=${encodeURIComponent(storyId)}`);
  const story = d?.story;
  if (!story?.title) throw new Error(`Fimfiction: no story ${storyId} in the API answer`);
  if (ratingCache.size > 200) ratingCache.clear();
  ratingCache.set(String(storyId), { mature: fimfictionIsMature(story), at: Date.now() });
  return story;
}

async function assertNotMature(storyId) {
  const hit = ratingCache.get(String(storyId));
  if (hit && Date.now() - hit.at < RATING_TTL_MS) {
    if (hit.mature) throw matureError();
    return;
  }
  if (fimfictionIsMature(await fimfictionStory(storyId))) throw matureError();
}

export async function tocFimfiction(url) {
  const storyId = fimfictionStoryId(url);
  if (!storyId) return [];
  const story = await fimfictionStory(storyId);
  if (fimfictionIsMature(story)) throw matureError();
  const chapters = (story.chapters || []).filter((c) =>
    /^https:\/\/(www\.)?fimfiction\.net\/story\/\d+\//.test(c?.link || ""));
  if (!chapters.length) throw new Error("Fimfiction: this story lists no chapters");
  const total = story.chapter_count ?? chapters.length;
  if (chapters.length !== total)
    throw incompleteError(
      `chapter list: story lists ${total} chapters but only ${chapters.length} could be read`
    );
  return chapters.map((c, i) => ({ url: c.link, title: c.title || `Chapter ${i + 1}` }));
}

export async function fimfictionMeta(url) {
  const storyId = fimfictionStoryId(url);
  if (!storyId) return null;
  const story = await fimfictionStory(storyId);
  if (fimfictionIsMature(story)) throw matureError();
  return {
    title: story.title,
    author: story.author?.name || "",
    cover: "",
    description: String(story.short_description || "").trim(),
  };
}

export async function bodyFimfiction(url) {
  const storyId = fimfictionStoryId(url);
  if (storyId) await assertNotMature(storyId);
  const html = await getText(url);
  const content = extractWithSelector(
    parseHtml(html),
    "#chapter_container .chapter_content, .chapter_content, #chapter_container"
  );
  const text = (content || "").replace(/<[^>]+>/g, "").trim();
  if (text.length < 50)
    throw Object.assign(
      new Error("Fimfiction: chapter text did not load (the site walls server readers; use the browser route)"),
      { blocked: true }
    );
  return content;
}
