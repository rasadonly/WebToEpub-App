import test from "node:test";
import assert from "node:assert/strict";
import { tocUniversalNovel } from "../../src/parsers/universalnovel.js";
import { mockSite } from "./_harness.js";

const SITE = "https://universalnovel.com";
const SERIES = `<a href="/other-chapter-9/">Sidebar</a><div class="eplister"><ul><li><a href="/demo-chapter-1/"><span>Ch. 1</span> Arrival</a></li>
  <li><a href="/demo-chapter-2/">Ch. 2</a></li><li><a href="/demo-chapter-1/">Again</a></li><li><a href="/series/demo/">Series</a></li></ul></div><a href="/other-chapter-3/#comment-1">Comment</a>`;
const EXPECTED = [{ url: `${SITE}/demo-chapter-1/`, title: "Ch. 1 Arrival" }, { url: `${SITE}/demo-chapter-2/`, title: "Ch. 2" }];

test("universalnovel: reads only the episode list, from a series or chapter address", async (t) => {
  mockSite(t, { [`${SITE}/series/demo/`]: SERIES });
  assert.deepEqual(await tocUniversalNovel(`${SITE}/series/demo`), EXPECTED);
  assert.deepEqual(await tocUniversalNovel(`${SITE}/demo-chapter-2/`), EXPECTED);
});

test("universalnovel: other pages and series without a list return no chapters", async (t) => {
  mockSite(t, { [`${SITE}/series/demo/`]: `<a href="/other-chapter-9/">Sidebar</a>` });
  assert.deepEqual(await tocUniversalNovel(`${SITE}/series/demo/`), []);
  assert.deepEqual(await tocUniversalNovel(`${SITE}/about/us/`), []);
});
