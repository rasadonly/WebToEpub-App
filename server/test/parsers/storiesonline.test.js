import test from "node:test";
import assert from "node:assert/strict";
import { tocStoriesOnline } from "../../src/parsers/storiesonline.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://storiesonline.net/s/123";

test("storiesonline: lists the story's numbered chapters once", async (t) => {
  mockSite(t, { [BOOK]: `<a href="/s/123/4001">One</a><a href="/s/123/4002">Two</a><a href="/s/123/4001">Start</a><a href="/s/123/reviews">Reviews</a><a href="/s/1234/9">Other story</a>` });
  assert.deepEqual(await tocStoriesOnline(`${BOOK}/demo-story`), [
    { url: `${BOOK}/4001`, title: "One" },
    { url: `${BOOK}/4002`, title: "Two" },
  ]);
});

test("storiesonline: an address without a story returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocStoriesOnline("https://storiesonline.net/library"), []);
  assert.equal(requests.length, 0);
});
