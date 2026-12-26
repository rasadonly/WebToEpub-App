// Through the real entry points: a partial list or chapter must reach the
// reader as an error, never be replaced by a fallback's shorter version.
import test from "node:test";
import assert from "node:assert/strict";
import { fetchChapterContent, fetchChapterLinks } from "../../src/fetcher.js";
import { fetchPagesComplete, retryTocPage } from "../../src/fetch/http.js";
import { mockSite, prose, textOf } from "./_harness.js";

const down = () => new Response("down", { status: 503 });

test("a site parser's incomplete list is not replaced by a guessed one", async (t) => {
  const BOOK = "https://m.xpaoshuba.com/Partlist/9";
  const row = (n) => `<a href="/Partlist/9/${n}.shtml">Chapter ${n}</a>`;
  mockSite(t, {
    [`${BOOK}/`]: Array.from({ length: 12 }, (_, i) => row(i + 1)).join("") + `<a href="/Partlist/9_2/">Last</a>`,
    [`${BOOK}_2/`]: down,
  });
  await assert.rejects(fetchChapterLinks(`${BOOK}/`), /^Error: Incomplete chapter list/);
});

test("a chapter with an unreadable later part fails instead of being cut short", async (t) => {
  const url = "https://www.novel543.com/1/8096_5.html";
  mockSite(t, { [url]: `<div class="chapter-content">${prose("First")}</div>`, [url.replace(".html", "_2.html")]: down });
  await assert.rejects(fetchChapterContent(url), /^Error: Incomplete chapter: part 2/);
});

test("a chapter whose later part does not exist is complete", async (t) => {
  const url = "https://www.novel543.com/1/8096_6.html";
  mockSite(t, { [url]: `<div class="chapter-content">${prose("Only")}</div>` });
  assert.match(textOf(await fetchChapterContent(url)), /^Only line 1 .*Only line 12 /);
});

test("pixiv chapters are read from the pixiv API", async (t) => {
  mockSite(t, { "https://www.pixiv.net/ajax/novel/42": { body: { content: "Invented first line\nInvented second line" } } });
  assert.equal(textOf(await fetchChapterContent("https://novel.pixiv.net/works/42")), "Invented first line Invented second line");
});

test("an incomplete list caused by a bot check is still recognised as blocked", async (t) => {
  mockSite(t, {});
  const wall = async () => { throw Object.assign(new Error("wall"), { blocked: true }); };
  const blockedAndIncomplete = (e) => e.blocked === true && /^Incomplete/.test(e.message);
  await assert.rejects(retryTocPage(wall, 1), blockedAndIncomplete);
  await assert.rejects(fetchPagesComplete(["a"], 1, wall), blockedAndIncomplete);
});
