import test from "node:test";
import assert from "node:assert/strict";
import { bodyTrekfanfiction, tocTrekfanfiction } from "../../src/parsers/trekfanfiction.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://trekfanfiction.example";

test("trekfanfiction: a post is one chapter, and next-post links are followed once", async (t) => {
  mockSite(t, {
    [`${SITE}/one`]: `<h1>First Watch</h1><a href="/about">About</a><div class="nav-next"><a href="/two#top">Second Watch</a></div>`,
    [`${SITE}/two`]: `<h1>Second Watch</h1><a rel="next" href="/one">Back round</a>`,
  });
  assert.deepEqual(await tocTrekfanfiction(`${SITE}/one#comments`), [
    { url: `${SITE}/one`, title: "First Watch" },
    { url: `${SITE}/two`, title: "Second Watch" },
  ]);
});

test("trekfanfiction: removes comment styles and share links", async (t) => {
  mockSite(t, { [`${SITE}/one`]: `<nav>Menu</nav><div class="entry-content">${prose("Bridge")}<div>#wpdevar_comment_1 span {color:red}</div><div class="sharedaddy">Tweet</div><p>Share this: Email</p></div>` });
  assert.equal(textOf(await bodyTrekfanfiction(`${SITE}/one`)), textOf(prose("Bridge")));
});

test("trekfanfiction: a page without a story is an error", async (t) => {
  mockSite(t, { [`${SITE}/none`]: `<p>Nothing here</p>` });
  await assert.rejects(bodyTrekfanfiction(`${SITE}/none`), /prose not found/);
});

test("trekfanfiction: removes a whole share block that has no class", async (t) => {
  mockSite(t, { [`${SITE}/one`]: `<div class="entry-content">${prose("Bridge")}<div><h3>Share this:</h3> <a href="/mail">Email</a></div></div>` });
  assert.equal(textOf(await bodyTrekfanfiction(`${SITE}/one`)), textOf(prose("Bridge")));
});
