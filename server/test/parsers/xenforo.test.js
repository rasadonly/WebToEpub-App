import test from "node:test";
import assert from "node:assert/strict";
import { bodyXenForo, tocXenForo } from "../../src/parsers/xenforo.js";
import { mockSite, prose, textOf } from "./_harness.js";

const THREAD = "https://forum.example.com/forum/threads/demo.42";
const mark = (n) => `<div class="structItem--threadmark"><div class="structItem-title"><a href="/forum/threads/demo.42/page-2#post-${n}">Part ${n}</a></div></div>`;
const marks = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => mark(from + i)).join("");

test("xenforo: lists threadmarks but not award links or other posts", async (t) => {
  mockSite(t, {
    [`${THREAD}/threadmarks?per_page=200`]: `${mark(5)}${mark(5)}${mark(8)}
      <div class="structItem--threadmark"><div class="structItem-title"><a href="/forum/awards/award/13/">Award</a></div></div>
      <a href="/forum/threads/demo.42/#post-6">Reply</a>`,
  });
  assert.deepEqual(await tocXenForo(`${THREAD}/page-3`), [
    { url: `${THREAD}/page-2#post-5`, title: "Part 5" },
    { url: `${THREAD}/page-2#post-8`, title: "Part 8" },
  ]);
});

test("xenforo: continues past 200 threadmarks", async (t) => {
  mockSite(t, {
    [`${THREAD}/threadmarks?per_page=200`]: marks(1, 200),
    [`${THREAD}/threadmarks?per_page=200&page=2`]: marks(201, 203),
  });
  const items = await tocXenForo(THREAD);
  assert.deepEqual(items.map((i) => i.title), Array.from({ length: 203 }, (_, i) => `Part ${i + 1}`));
});

test("xenforo: rejects addresses without a thread and threads without threadmarks", async (t) => {
  mockSite(t, { [`${THREAD}/threadmarks?per_page=200`]: "<p>Nothing here</p>" });
  await assert.rejects(tocXenForo("https://forum.example.com/forum/members/ann.1/"), /no thread id/);
  await assert.rejects(tocXenForo(THREAD), /no threadmarks/);
});

test("xenforo: reads exactly the linked post and never a neighbour", async (t) => {
  const post = (n, word) => `<article id="js-post-${n}"><div class="bbWrapper">${prose(word)}</div><footer>Like</footer></article>`;
  mockSite(t, { [`${THREAD}/page-2`]: post(4, "Earlier") + post(5, "Wanted") });
  const text = textOf(await bodyXenForo(`${THREAD}/page-2#post-5`));
  assert.match(text, /^Wanted line 1 .*Wanted line 12 /);
  assert.doesNotMatch(text, /Earlier|Like/);
  await assert.rejects(bodyXenForo(`${THREAD}/page-2#post-9`), /post 9 not found/);
});

test("xenforo: exactly 200 threadmarks end normally, a failed page is an error", async (t) => {
  const first = { [`${THREAD}/threadmarks?per_page=200`]: marks(1, 200) };
  mockSite(t, first);
  assert.equal((await tocXenForo(THREAD)).length, 200);
  t.mock.restoreAll();
  mockSite(t, { ...first, [`${THREAD}/threadmarks?per_page=200&page=2`]: () => new Response("down", { status: 500 }) });
  await assert.rejects(tocXenForo(THREAD), /Incomplete chapter list/);
});
