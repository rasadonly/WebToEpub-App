import test from "node:test";
import assert from "node:assert/strict";
import { tocTruyenNhabo } from "../../src/parsers/truyennhabo.js";
import { mockSite } from "./_harness.js";

const SITE = "https://www.truyennhabo.com";
const feed = (label, start) => `${SITE}/feeds/posts/default/-/${encodeURIComponent(label)}?alt=json&max-results=500&start-index=${start}`;
const entry = (n, title = `Demo - Chapter ${n}`) => ({
  title: { $t: title },
  link: [{ rel: "self", href: `${SITE}/feeds/${n}` }, { rel: "alternate", href: `${SITE}/2024/01/demo-${n}.html` }],
});

test("truyennhabo: takes the series label from a post and sorts its chapters", async (t) => {
  mockSite(t, {
    [`${SITE}/2024/01/demo-2.html`]: `<div data-label="Demo Book">Reader</div>`,
    [feed("Demo Book", 1)]: { feed: { entry: [entry(10), entry(0, "Demo - Notice"), entry(2), entry(1)] } },
  });
  assert.deepEqual(await tocTruyenNhabo(`${SITE}/2024/01/demo-2.html`), [1, 2, 10].map((n) => ({
    url: `${SITE}/2024/01/demo-${n}.html`, title: `Demo - Chapter ${n}`,
  })));
});

test("truyennhabo: a label address reads every page of the feed", async (t) => {
  const newestFirst = Array.from({ length: 501 }, (_, i) => entry(501 - i));
  mockSite(t, {
    [feed("Demo Book", 1)]: { feed: { entry: newestFirst.slice(0, 500) } },
    [feed("Demo Book", 501)]: { feed: { entry: newestFirst.slice(500) } },
  });
  const items = await tocTruyenNhabo(`${SITE}/search/label/Demo%20Book`);
  assert.deepEqual(items.map((i) => i.title), Array.from({ length: 501 }, (_, i) => `Demo - Chapter ${i + 1}`));
});

test("truyennhabo: a page without a series returns no chapters", async (t) => {
  mockSite(t, { [`${SITE}/p/about.html`]: "<title>About</title>" });
  assert.deepEqual(await tocTruyenNhabo(`${SITE}/p/about.html`), []);
});

test("truyennhabo: sorts decimal chapters between whole ones", async (t) => {
  mockSite(t, { [feed("Demo Book", 1)]: { feed: { entry: [entry(11), entry(10.5), entry(10)] } } });
  const items = await tocTruyenNhabo(`${SITE}/search/label/Demo%20Book`);
  assert.deepEqual(items.map((i) => i.title), ["Demo - Chapter 10", "Demo - Chapter 10.5", "Demo - Chapter 11"]);
});

test("truyennhabo: a feed that cannot be loaded is an error, and series names are decoded", async (t) => {
  const requests = mockSite(t, { "https://www.truyennhabo.com/2024/01/x.html": `<a data-label="Demo &amp; Co"></a>` });
  await assert.rejects(tocTruyenNhabo("https://www.truyennhabo.com/2024/01/x.html"), /Incomplete chapter list/);
  assert.match(requests.at(-1).url, /\/-\/Demo%20%26%20Co\?/);
});
