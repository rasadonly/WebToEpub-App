import test from "node:test";
import assert from "node:assert/strict";
import { tocXpaoshuba } from "../../src/parsers/xpaoshuba.js";
import { mockSite } from "./_harness.js";

const SITE = "https://m.xpaoshuba.com";
const link = (id, title = `第${id}章`, book = 12) => `<a href="/Partlist/${book}/${id}.shtml">${title}</a>`;

test("xpaoshuba: walks every list page in order without repeats", async (t) => {
  mockSite(t, {
    [`${SITE}/Partlist/12/`]: `${link(1, "One")}${link(2, "Two")}${link(9, "Other book", 77)}<a href="/Partlist/12_3/">Last</a>`,
    [`${SITE}/Partlist/12_2/`]: `${link(2, "Two again")}${link(3, "Three")}`,
    [`${SITE}/Partlist/12_3/`]: link(4, "Four"),
  });
  assert.deepEqual(await tocXpaoshuba(`${SITE}/book/12/`), ["One", "Two", "Three", "Four"].map((title, i) => ({
    url: `${SITE}/Partlist/12/${i + 1}.shtml`, title,
  })));
});

test("xpaoshuba: puts a newest-first numbered list in reading order", async (t) => {
  const newestFirst = Array.from({ length: 12 }, (_, i) => 12 - i);
  mockSite(t, { [`${SITE}/Partlist/12/`]: newestFirst.map((n) => link(n)).join("") });
  const items = await tocXpaoshuba(`${SITE}/Partlist/12_2/`);
  assert.deepEqual(items.map((i) => i.title), newestFirst.reverse().map((n) => `第${n}章`));
});

test("xpaoshuba: an address without a book returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocXpaoshuba(`${SITE}/sort/1/`), []);
  assert.equal(requests.length, 0);
});

test("xpaoshuba: retries a failed list page and never skips it silently", async (t) => {
  let recovers = true;
  let calls = 0;
  mockSite(t, {
    [`${SITE}/Partlist/12/`]: `${link(1, "One")}<a href="/Partlist/12_3/">Last</a>`,
    [`${SITE}/Partlist/12_2/`]: () => (recovers && ++calls > 1 ? link(2, "Two") : new Response("busy", { status: 503 })),
    [`${SITE}/Partlist/12_3/`]: link(3, "Three"),
  });
  assert.deepEqual((await tocXpaoshuba(`${SITE}/book/12/`)).map((i) => i.title), ["One", "Two", "Three"]);
  recovers = false;
  await assert.rejects(tocXpaoshuba(`${SITE}/book/12/`), /Incomplete chapter list: .*please try again/);
});
