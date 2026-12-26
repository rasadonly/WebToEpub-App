import test from "node:test";
import assert from "node:assert/strict";
import { tocNovelCeo } from "../../src/parsers/novelceo.js";
import { mockSite } from "./_harness.js";

const SITE = "https://novelceo.com";

test("novelceo: reads the full list from the archive endpoint", async (t) => {
  mockSite(t, { [`${SITE}/ajax/chapter-archive?novelId=demo`]: `<a href="/novel/demo/chapter-1">Part <i>1</i></a><a href="/novel/demo/chapter-2">Part 2</a><a href="/novel/demo/chapter-1">Start</a><a href="/novel/demo">Demo</a>` });
  assert.deepEqual(await tocNovelCeo(`${SITE}/novel/demo/?from=home`), [
    { url: `${SITE}/novel/demo/chapter-1`, title: "Part 1" },
    { url: `${SITE}/novel/demo/chapter-2`, title: "Part 2" },
  ]);
});

test("novelceo: returns no chapters when the endpoint is missing or there is no book", async (t) => {
  mockSite(t, {});
  assert.deepEqual(await tocNovelCeo(`${SITE}/novel/demo`), []);
  assert.deepEqual(await tocNovelCeo(`${SITE}/`), []);
});

test("novelceo: a failed list is an error, not an empty book", async (t) => {
  mockSite(t, { [`${SITE}/ajax/chapter-archive?novelId=demo`]: () => new Response("down", { status: 500 }) });
  await assert.rejects(tocNovelCeo(`${SITE}/novel/demo`), /Incomplete chapter list/);
});
