import test from "node:test";
import assert from "node:assert/strict";
import { bodyReadonlymind, tocReadonlymind } from "../../src/parsers/readonlymind.js";
import { mockSite, prose, textOf } from "./_harness.js";

const STORY = "https://readonlymind.com/@writer/Demo/";

test("readonlymind: lists only this story's chapters, from any chapter address", async (t) => {
  mockSite(t, {
    [STORY]: `<a href="/@writer/Demo/99/">Teaser</a><section id="chapter-list"><a href="/@writer/Demo/1/">Arrival</a><a href="/@writer/Demo/2/">Departure</a><a href="/@writer/Other/1/">Other story</a></section>`,
  });
  assert.deepEqual(await tocReadonlymind(`${STORY}2/`), [
    { url: `${STORY}1/`, title: "Arrival" },
    { url: `${STORY}2/`, title: "Departure" },
  ]);
});

test("readonlymind: without a list, counts chapters until the first missing one", async (t) => {
  mockSite(t, { [STORY]: "<p>Demo</p>", [`${STORY}1/`]: "<p>1</p>", [`${STORY}2/`]: "<p>2</p>", [`${STORY}4/`]: "<p>4</p>" });
  assert.deepEqual(await tocReadonlymind(STORY), [
    { url: `${STORY}1/`, title: "Chapter 1" },
    { url: `${STORY}2/`, title: "Chapter 2" },
  ]);
});

test("readonlymind: drops the header, tags and navigation around the prose", async (t) => {
  mockSite(t, {
    [`${STORY}1/`]: `<h1>Age verification required</h1><article><header>Demo by writer</header><div>Tags: demo</div><nav>First chapter</nav>${prose("Story")}<nav>Next chapter</nav></article>`,
  });
  assert.match(textOf(await bodyReadonlymind(`${STORY}1/`)), /^Story line 1 .*Story line 12 is an invented sentence used only for testing\.$/);
});

test("readonlymind: a page without an article is an error", async (t) => {
  mockSite(t, { [`${STORY}1/`]: "<h1>Age verification required</h1>" });
  await assert.rejects(bodyReadonlymind(`${STORY}1/`), /prose not found/);
});
