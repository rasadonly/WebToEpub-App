import test from "node:test";
import assert from "node:assert/strict";
import { tocPawRead } from "../../src/parsers/pawread.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://pawread.com/novel/demo";
const row = (id, title) => `<div class="item-box" onclick="goC('${id}')"><span class="c_title">${title}</span></div>`;

test("pawread: builds chapter addresses from the clickable list", async (t) => {
  mockSite(t, { [`${BOOK}/`]: `<a href="/novel/demo/300.html">Latest Release</a>${row(999, "Decoy above the list")}<div id="chapter-list-1">${row(101, " Chapter 1 ")}${row(102, "Chapter 2")}</div>` });
  assert.deepEqual(await tocPawRead(`${BOOK}/`), [
    { url: `${BOOK}/101.html`, title: "Chapter 1" },
    { url: `${BOOK}/102.html`, title: "Chapter 2" },
  ]);
});

test("pawread: a page without a chapter list gives no chapters", async (t) => {
  mockSite(t, { [`${BOOK}/`]: row(999, "Decoy") });
  assert.deepEqual(await tocPawRead(`${BOOK}/`), []);
});

test("pawread: decodes entities in titles", async (t) => {
  mockSite(t, { [`${BOOK}/`]: `<div id="chapter-list-1">${row(101, "Don&#39;t Stop &amp; Go")}</div>` });
  assert.equal((await tocPawRead(`${BOOK}/`))[0].title, "Don't Stop & Go");
});
