import test from "node:test";
import assert from "node:assert/strict";
import { tocBloodshedverse } from "../../src/parsers/bloodshedverse.js";
import { mockSite } from "./_harness.js";

const PAGE = "https://bloodshedverse.com/stories.php";
const LIST = `<a href="stories.php?go=read&amp;no=70">Chapters 1 and 2</a><a href="stories.php?go=read&amp;no=70#end">Again</a>
  <a href="stories.php?go=read&amp;no=74#top"></a><a href="stories.php?go=author&amp;no=5">Author</a><a href="index.php">Home</a>`;
const EXPECTED = [{ url: `${PAGE}?go=read&no=70`, title: "Chapters 1 and 2" }, { url: `${PAGE}?go=read&no=74`, title: "Part 2" }];

test("bloodshedverse: lists each reading page once", async (t) => {
  mockSite(t, { [`${PAGE}?go=chapters&no=70`]: LIST });
  assert.deepEqual(await tocBloodshedverse(`${PAGE}?go=chapters&no=70`), EXPECTED);
});

test("bloodshedverse: finds the chapter list from a reading page", async (t) => {
  mockSite(t, {
    [`${PAGE}?go=read&no=74`]: `<a href="index.php">Home</a><a href="stories.php?go=chapters&amp;no=70">Chapters</a>`,
    [`${PAGE}?go=chapters&no=70`]: LIST,
  });
  assert.deepEqual(await tocBloodshedverse(`${PAGE}?go=read&no=74`), EXPECTED);
});

test("bloodshedverse: a missing story number or empty list is an error", async (t) => {
  mockSite(t, { [`${PAGE}?go=chapters&no=70`]: "<p>None</p>" });
  await assert.rejects(tocBloodshedverse(PAGE), /no story number/);
  await assert.rejects(tocBloodshedverse(`${PAGE}?no=70`), /no chapters found/);
});
