import test from "node:test";
import assert from "node:assert/strict";
import { RIDI_GQL, ridiGql, ridiPostJson, ridiSeriesId, ridiSeriesPage } from "../../src/parsers/ridibooks.js";
import { mockSite } from "./_harness.js";

const nextData = (data) => `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;

test("ridibooks: takes the book id from series pages only", () => {
  assert.equal(ridiSeriesId("https://ridibooks.com/books/123456?ref=x"), "123456");
  assert.throws(() => ridiSeriesId("https://ridibooks.com/author/123456"), /could not read the book id/);
  assert.throws(() => ridiSeriesId("https://ridibooks.com/books/demo"), /could not read the book id/);
});

test("ridibooks: finds the header and episode cells in the series page data", async (t) => {
  const header = { title: "Demo Book" };
  const episodes = { books: [{ bookId: "501", title: "Episode 1" }] };
  const cells = [
    { type: "Banner", id: "ad-cell" },
    { type: "BookDetailHomeHeader", id: "head-cell", cell__BookDetailHomeHeader: header },
    { type: "BookDetailHomeEpisodeBookList", id: "list-cell", cell__BookDetailHomeEpisodeBookList: episodes },
  ];
  mockSite(t, {
    "https://ridibooks.com/books/123456": nextData({ props: { pageProps: { sectionProps: { gridQuery: { riGrid: { grid: { cells } } } } } } }),
  });
  const page = await ridiSeriesPage("123456");
  assert.deepEqual(page.header, header);
  assert.deepEqual(page.episodeCell, episodes);
  assert.equal(page.episodeCellId, "list-cell");
});

test("ridibooks: a series page without its data block is an error", async (t) => {
  mockSite(t, { "https://ridibooks.com/books/1": "<p>New layout</p>" });
  await assert.rejects(ridiSeriesPage("1"), /did not contain its data block/);
});

test("ridibooks: a refused request moves to the next route, which is then remembered", async (t) => {
  const target = "https://ridibooks.com/api/demo";
  let calls = 0;
  const requests = mockSite(t, {
    [target]: () => (++calls === 1 ? new Response("denied", { status: 403 }) : { ok: calls }),
  });
  assert.deepEqual(await ridiPostJson(target, { episode: 7 }), { ok: 2 });
  assert.deepEqual(await ridiPostJson(target, { episode: 8 }), { ok: 3 });
  assert.deepEqual(requests.map((r) => [r.method, JSON.parse(r.body).episode]), [["POST", 7], ["POST", 7], ["POST", 8]]);
});

test("ridibooks: GraphQL returns data and reports API errors", async (t) => {
  const requests = mockSite(t, {
    [RIDI_GQL]: ({ body }) => (JSON.parse(body).variables.id === "good" ? { data: { value: 5 } } : { errors: [{ message: "bad id" }] }),
  });
  assert.deepEqual(await ridiGql("query Demo", { id: "good" }), { value: 5 });
  assert.deepEqual(JSON.parse(requests[0].body), { query: "query Demo", variables: { id: "good" } });
  await assert.rejects(ridiGql("query Demo", { id: "other" }), /Ridibooks API: bad id/);
});
