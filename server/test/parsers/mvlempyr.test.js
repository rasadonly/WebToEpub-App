import test from "node:test";
import assert from "node:assert/strict";
import { tocMvlempyr } from "../../src/parsers/mvlempyr.js";
import { mockSite } from "./_harness.js";

const SITE = "https://www.mvlempyr.io";
// 7^12 mod 1999999997, worked out separately from the parser.
const TAG = 13841287201 % 1999999997;
const api = (page) => `https://chap.heliosarchive.online/wp-json/wp/v2/posts?tags=${TAG}&per_page=500&page=${page}`;
const post = (n, name) => ({ acf: { chapter_number: String(n), ch_name: name } });

test("mvlempyr: works out the book's tag and reads every API page in order", async (t) => {
  mockSite(t, {
    [`${SITE}/novel/demo`]: `<div id="novel-code">12</div><a href="/chapter/99-1">Other book</a>`,
    [api(1)]: Response.json([post(3, "Three"), post(2, "")], { headers: { "x-wp-totalpages": "2" } }),
    [api(2)]: Response.json([post(1, "One"), { acf: { ch_name: "Notice" } }], { headers: { "x-wp-totalpages": "2" } }),
  });
  assert.deepEqual(await tocMvlempyr(`${SITE}/novel/demo`), [
    { url: `${SITE}/chapter/12-1`, title: "One" }, { url: `${SITE}/chapter/12-2`, title: "Chapter 2" }, { url: `${SITE}/chapter/12-3`, title: "Three" },
  ]);
});

test("mvlempyr: a page without a book code returns no chapters", async (t) => {
  const requests = mockSite(t, { [`${SITE}/about`]: "<p>About</p>" });
  assert.deepEqual(await tocMvlempyr(`${SITE}/about`), []);
  assert.deepEqual(requests.map((r) => r.url), [`${SITE}/about`]);
});

test("mvlempyr: keeps the prologue and half chapters", async (t) => {
  mockSite(t, { [`${SITE}/novel/demo`]: `<div id="novel-code">12</div>`, [api(1)]: [post(10.5, "Extra"), post(10, "Ten"), post(0, "Prologue")] });
  assert.deepEqual((await tocMvlempyr(`${SITE}/novel/demo`)).map((i) => i.title), ["Prologue", "Ten", "Extra"]);
});

test("mvlempyr: a failed list page is retried once, then reported", async (t) => {
  let calls = 0;
  const two = { headers: { "x-wp-totalpages": "2" } };
  const requests = mockSite(t, {
    [`${SITE}/novel/demo`]: `<div id="novel-code">12</div>`,
    [api(1)]: Response.json([post(2, "Two")], two),
    [api(2)]: () => (++calls === 2 ? Response.json([post(1, "One")], two) : new Response("busy", { status: 503 })),
  });
  assert.deepEqual((await tocMvlempyr(`${SITE}/novel/demo`)).map((i) => i.title), ["One", "Two"]);
  calls = 2;
  await assert.rejects(tocMvlempyr(`${SITE}/novel/demo`), /Incomplete chapter list: .*please try again/);
  assert.equal(requests.filter((r) => r.url === api(2)).length, 4);
});
