import test from "node:test";
import assert from "node:assert/strict";
import { tocStoriesOfArda } from "../../src/parsers/storiesofarda.js";
import { mockSite } from "./_harness.js";

const SITE = "https://www.storiesofarda.com";
const BOOK = `${SITE}/story/12`;

test("storiesofarda: a chapter address lists the whole story once, in page order", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/story/13/chapter/1">Other story</a><a href="/story/12/reviews">Reviews</a><a href="/story/12/chapter/101">Morning</a>
      <a href="/story/12/chapter/102"></a><a href="/story/12/chapter/101">Start reading</a>`,
  });
  assert.deepEqual(await tocStoriesOfArda(`${BOOK}/chapter/102`), [
    { url: `${BOOK}/chapter/101`, title: "Morning" },
    { url: `${BOOK}/chapter/102`, title: "Chapter 2" },
  ]);
});

test("storiesofarda: a wrong address or an empty story is an error", async (t) => {
  mockSite(t, { [BOOK]: "<p>Nothing yet</p>" });
  await assert.rejects(tocStoriesOfArda(`${SITE}/author/12`), /no story id/);
  await assert.rejects(tocStoriesOfArda(BOOK), /no chapters found/);
});
