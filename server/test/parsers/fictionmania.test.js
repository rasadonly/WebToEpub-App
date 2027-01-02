import test from "node:test";
import assert from "node:assert/strict";
import { bodyFictionmania, fictionmaniaStoryUrl, tocFictionmania } from "../../src/parsers/fictionmania.js";
import { mockSite, prose, textOf } from "./_harness.js";

const STORY = "https://fictionmania.tv/stories/readtextstory.html?storyID=123";
const PAGE = (title) => `<title>${title}</title><pre>${prose("Story")}</pre>`;

test("fictionmania: a story is one chapter named after the page title", async (t) => {
  mockSite(t, { [STORY]: PAGE("FictionMania Story: Demo Story") });
  assert.deepEqual(await tocFictionmania(`${STORY}#top`), [{ url: STORY, title: "Demo Story" }]);
  assert.match(textOf(await bodyFictionmania(STORY)), /^Story line 1 .*Story line 12 /);
});

test("fictionmania: details/html/http addresses canonicalise to readtextstory", async (t) => {
  const requests = mockSite(t, { [STORY]: PAGE("FictionMania Story: Demo Story") });
  for (const variant of [
    "https://fictionmania.tv/stories/details.html?storyID=123",
    "https://www.fictionmania.tv/stories/readhtmlstory.html?storyID=123",
    "http://fictionmania.tv/stories/readststory.html?storyID=123",
  ]) {
    assert.deepEqual(await tocFictionmania(variant), [{ url: STORY, title: "Demo Story" }]);
  }
  assert.ok(requests.every((r) => r.url === STORY));
  assert.equal(fictionmaniaStoryUrl(STORY), STORY);
});

test("fictionmania: the server-error stub is refused, not shipped as a chapter", async (t) => {
  mockSite(t, { [STORY]: "<title>Server Error</title><p>Server Error</p>" });
  await assert.rejects(tocFictionmania(STORY), (e) => e.restricted === true && /no story text/.test(e.message));
  await assert.rejects(bodyFictionmania(STORY), /no story text/);
});

test("fictionmania: a link without a story id is refused", async () => {
  await assert.rejects(tocFictionmania("https://fictionmania.tv/enter.html"), /no story id/);
});
