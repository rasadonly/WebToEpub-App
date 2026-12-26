import test from "node:test";
import assert from "node:assert/strict";
import { tocMadara } from "../../src/parsers/madara.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://madara.example/novel/demo/";
const AJAX = `${BOOK}ajax/chapters/`;
const row = (n, attrs = "") => `<li class="wp-manga-chapter"><a href="${BOOK}chapter-${n}/"${attrs}> Chapter ${n} </a></li>`;
const chapters = (...numbers) => numbers.map((n) => ({ url: `${BOOK}chapter-${n}/`, title: `Chapter ${n}` }));

test("madara: turns the newest-first list around and leaves out locked chapters", async (t) => {
  mockSite(t, { [AJAX]: `<a href="/login">Login</a>${row(3, ' title="Premium chapter"')}${row(2)}${row(1)}${row(1)}` });
  assert.deepEqual(await tocMadara(`${BOOK}?style=list`), chapters(1, 2));
});

test("madara: merges every page when the list is only served to POST", async (t) => {
  const post = (html) => ({ method }) => (method === "POST" ? html : "<p>Book page</p>");
  mockSite(t, {
    [AJAX]: post(`Page 1 of 3 ${row(6)}${row(5)}`),
    [`${AJAX}?t=2`]: post(`${row(4)}${row(3)}`),
    [`${AJAX}?t=3`]: post(`${row(2)}${row(1)}`),
  });
  assert.deepEqual(await tocMadara(BOOK), chapters(1, 2, 3, 4, 5, 6));
});

test("madara: older themes use the site-wide endpoint with the book's number", async (t) => {
  mockSite(t, {
    [BOOK]: `<body class="postid-321"><a href="/about">About</a></body>`,
    "https://madara.example/wp-admin/admin-ajax.php": ({ method, body }) =>
      method === "POST" && body === "action=manga_get_chapters&manga=321" ? row(2) + row(1) : "0",
  });
  assert.deepEqual(await tocMadara(BOOK), chapters(1, 2));
});

test("madara: when one route loses a page, another route still gives the full list", async (t) => {
  let page2 = 0;
  const post = (html) => ({ method }) => (method === "POST" ? html : "<p>Book page</p>");
  mockSite(t, {
    [AJAX]: post(`Page 1 of 3 ${row(6)}${row(5)}`),
    [`${AJAX}?t=2`]: () => (++page2 <= 2 ? new Response("down", { status: 500 }) : row(4) + row(3)),
    [`${AJAX}?t=3`]: post(row(2) + row(1)),
  });
  assert.deepEqual(await tocMadara(BOOK), chapters(1, 2, 3, 4, 5, 6));
  assert.equal(page2, 3);
});

test("madara: a list page that never loads is an error, not a shorter book", async (t) => {
  const pages = (t2, t3) => ({
    [AJAX]: ({ method }) => (method === "POST" ? `Page 1 of 3 ${row(6)}${row(5)}` : "<p>Book page</p>"),
    [`${AJAX}?t=2`]: t2,
    [`${AJAX}?t=3`]: t3,
    [BOOK]: row(6), // the older method must not be used to paper over it
  });
  const down = new Response("down", { status: 500 });
  mockSite(t, pages(down, row(1)));
  await assert.rejects(tocMadara(BOOK), /Incomplete chapter list/);
  t.mock.restoreAll();
  mockSite(t, pages(row(4), down));
  await assert.rejects(tocMadara(BOOK), /Incomplete chapter list/);
  t.mock.restoreAll();
  mockSite(t, pages(row(4), "<p>No more chapters</p>"));
  assert.deepEqual(await tocMadara(BOOK), chapters(4, 5, 6)); // the site itself says the list is over
});

test("madara: a paged list sent to GET requests is read in full", async (t) => {
  const li = (n) => `<li class="wp-manga-chapter"><a href="https://paged.example.com/novel/demo/chapter-${n}/">Chapter ${n}</a></li>`;
  const base = "https://paged.example.com/novel/demo/ajax/chapters/";
  mockSite(t, { [base]: `${li(4)}${li(3)}<span>Page 1 of 2</span>`, [`${base}?t=2`]: `${li(2)}${li(1)}` });
  assert.deepEqual((await tocMadara("https://paged.example.com/novel/demo/")).map((i) => i.title), [1, 2, 3, 4].map((n) => `Chapter ${n}`));
});
