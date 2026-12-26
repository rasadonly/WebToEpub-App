import test from "node:test";
import assert from "node:assert/strict";
import { tocAsianovel } from "../../src/parsers/asianovel.js";
import { mockSite } from "./_harness.js";

const SITE = "https://www.asianovel.net";

test("asianovel: uses the www address and reads only the chapter list", async (t) => {
  mockSite(t, {
    [`${SITE}/story/demo/`]: `<a href="${SITE}/chapter/latest/">Latest</a><ol class="chapter-group__list"><li><a href="${SITE}/chapter/one/">One</a></li>
      <li><a href='${SITE}/chapter/two/'><span>Two</span></a><a href="${SITE}/chapter/one/">Again</a></li></ol><a href="${SITE}/story/other/">Other</a>`,
  });
  assert.deepEqual(await tocAsianovel("https://asianovel.net/story/demo/"), [
    { url: `${SITE}/chapter/one/`, title: "One" },
    { url: `${SITE}/chapter/two/`, title: "Two" },
  ]);
});

test("asianovel: a page without a chapter list returns no chapters", async (t) => {
  mockSite(t, { [`${SITE}/story/demo/`]: `<a href="${SITE}/chapter/latest/">Latest</a>` });
  assert.deepEqual(await tocAsianovel(`${SITE}/story/demo/`), []);
});
