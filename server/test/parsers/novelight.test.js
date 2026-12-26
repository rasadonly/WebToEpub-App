import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelight, tocNovelight } from "../../src/parsers/novelight.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://novelight.net";

test("novelight: lists the newest-first chapters in reading order, once each", async (t) => {
  mockSite(t, { [`${SITE}/book/demo`]: `<a href="/book/other">Other</a><a href="/book/chapter/12">New</a><a href="/book/chapter/11">Old</a><a href="/book/chapter/12">New again</a>` });
  assert.deepEqual(await tocNovelight(`${SITE}/book/demo`), [
    { url: `${SITE}/book/chapter/11`, title: "Chapter 11" },
    { url: `${SITE}/book/chapter/12`, title: "Chapter 12" },
  ]);
});

test("novelight: reads the text on the page", async (t) => {
  mockSite(t, { [`${SITE}/book/chapter/11`]: `<nav>Menu</nav><div class="chapter-text">${prose("Lantern")}<div class="ads">Buy now</div></div>` });
  assert.equal(textOf(await bodyNovelight(`${SITE}/book/chapter/11`)), textOf(prose("Lantern")));
});

test("novelight: asks the reader endpoint when the page has no text", async (t) => {
  const requests = mockSite(t, {
    [`${SITE}/book/chapter/12`]: `<div class="chapter-text">Loading</div>`,
    [`${SITE}/book/ajax/read-chapter/12`]: { content: prose("Loaded") },
  });
  assert.equal(await bodyNovelight(`${SITE}/book/chapter/12`), prose("Loaded"));
  assert.equal(requests.at(-1).headers.get("x-requested-with"), "XMLHttpRequest");
});
