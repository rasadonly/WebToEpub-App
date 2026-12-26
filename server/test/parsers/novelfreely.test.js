import test from "node:test";
import assert from "node:assert/strict";
import { bodyNovelFreely, tocNovelFreely } from "../../src/parsers/novelfreely.js";
import { mockSite, prose, textOf } from "./_harness.js";

const BOOK = "https://novelfreely.com/novel/demo";
const flight = (chapters, extra = "") => `<a href="/novel/other">Other book</a><script>push("${JSON.stringify({ chapters }).replace(/"/g, '\\"')}${extra}")</script>`;
const ch = (n, title = `Part ${n}`) => ({ id: `chapter-${n}-ab${n}`, serial: n, slug: "x", title });
const row = (n, title = `Part ${n}`) => ({ url: `${BOOK}/chapter/chapter-${n}-ab${n}`, title });

test("novelfreely: collects every page of the chapter list in order", async (t) => {
  const requests = mockSite(t, {
    [BOOK]: flight([ch(2), ch(1)], '\\"total\\":5'),
    [`${BOOK}?page=2`]: flight([ch(3), ch(4, "")]),
    [`${BOOK}?page=3`]: flight([ch(5)]),
  });
  assert.deepEqual(await tocNovelFreely(BOOK), [row(1), row(2), row(3), row(4, "Chapter 4"), row(5)]);
  assert.deepEqual(new Set(requests.map((r) => r.url)), new Set([BOOK, `${BOOK}?page=2`, `${BOOK}?page=3`]));
});

test("novelfreely: asks again for a page that came back short", async (t) => {
  let calls = 0;
  mockSite(t, {
    [BOOK]: flight([ch(1), ch(2)], '\\"total\\":5'),
    [`${BOOK}?page=2`]: () => (++calls === 1 ? "<p>Busy</p>" : flight([ch(3), ch(4)])),
    [`${BOOK}?page=3`]: flight([ch(5)]),
  });
  assert.deepEqual(await tocNovelFreely(BOOK), [1, 2, 3, 4, 5].map((n) => row(n)));
  assert.equal(calls, 2);
});

test("novelfreely: reads the chapter without buttons and the next-chapter line", async (t) => {
  mockSite(t, { [`${BOOK}/chapter/chapter-1-ab1`]: `<nav>Site menu</nav><article id="chapter-content">${prose("Story")}<button>Report</button><script>ads()</script><p>Next Chapter</p></article>` });
  const text = textOf(await bodyNovelFreely(`${BOOK}/chapter/chapter-1-ab1`));
  assert.match(text, /^Story line 1 .*Story line 12 .*testing\.$/);
  assert.doesNotMatch(text, /Site menu|Report|ads|Next Chapter/);
});

test("novelfreely: keeps quotes and symbols in titles", async (t) => {
  mockSite(t, { [BOOK]: flight([ch(1, 'The "King" & Co')], '\\"total\\":1').replace("&", "\\u0026") });
  assert.deepEqual(await tocNovelFreely(BOOK), [row(1, 'The "King" & Co')]);
});

test("novelfreely: a last page that fails is retried, then reported", async (t) => {
  let ok = false;
  let calls = 0;
  mockSite(t, {
    [BOOK]: flight([ch(1), ch(2)], '\\"total\\":3'),
    [`${BOOK}?page=2`]: () => { calls++; return ok ? flight([ch(3)]) : new Response("busy", { status: 500 }); },
  });
  await assert.rejects(tocNovelFreely(BOOK), /Incomplete chapter list: 1 of 2 .*please try again/);
  assert.ok(calls > 1);
  ok = true;
  assert.deepEqual(await tocNovelFreely(BOOK), [1, 2, 3].map((n) => row(n)));
});

test("novelfreely: an empty page is the end of the list only after the last full page", async (t) => {
  let third = "<p>No chapters</p>";
  mockSite(t, { [BOOK]: flight([ch(1)], '\\"total\\":3'), [`${BOOK}?page=2`]: () => (third.startsWith("<p>") ? flight([ch(2)]) : "<p>Busy</p>"), [`${BOOK}?page=3`]: () => third });
  assert.deepEqual(await tocNovelFreely(BOOK), [row(1), row(2)]);
  third = flight([ch(3)]);
  await assert.rejects(tocNovelFreely(BOOK), /Incomplete chapter list/);
});
