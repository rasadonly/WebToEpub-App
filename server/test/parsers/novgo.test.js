import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovGo, tocNovGo } from "../../src/parsers/novgo.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://novgo.me";
const options = `<select><option value="">Choose</option><option value="/demo/chapter-1"> One </option><option value="/demo/chapter-2">Two</option></select>`;
const expected = [{ url: `${SITE}/demo/chapter-1`, title: "One" }, { url: `${SITE}/demo/chapter-2`, title: "Two" }];

test("novgo: reads the chapter list from the options endpoint", async (t) => {
  mockSite(t, {
    [`${SITE}/demo`]: `<div data-novel-id="31"></div><a href="/demo/chapter-9">Latest</a>`,
    [`${SITE}/ajax-chapter-option?novelId=31`]: options,
  });
  assert.deepEqual(await tocNovGo(`${SITE}/demo`), expected);
});

test("novgo: finds the book id in a script, and says so when there is none", async (t) => {
  mockSite(t, {
    [`${SITE}/demo`]: `<script>var novelId = "31";</script>`,
    [`${SITE}/ajax-chapter-option?novelId=31`]: options,
    [`${SITE}/about`]: "<p>About us</p>",
  });
  assert.deepEqual(await tocNovGo(`${SITE}/demo`), expected);
  await assert.rejects(tocNovGo(`${SITE}/about`), /novelId not found/);
});

test("novgo: reads only the chapter text", async (t) => {
  mockSite(t, {
    [`${SITE}/demo/chapter-1`]: `<div>Site menu</div><div id="chr-content">${prose("Story")}<ins>Buy now</ins><script>track()</script></div>`,
    [`${SITE}/demo/chapter-2`]: `<div>Site menu</div>`,
  });
  const text = textOf(await bodyNovGo(`${SITE}/demo/chapter-1`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|Buy now|track/);
  assert.equal(await bodyNovGo(`${SITE}/demo/chapter-2`), "");
});
