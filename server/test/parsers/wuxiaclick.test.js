import test from "node:test";
import assert from "node:assert/strict";
import { tocWuxiaClick } from "../../src/parsers/wuxiaclick.js";
import { mockSite } from "./_harness.js";

const SITE = "https://wuxia.click";
const link = (n, slug = "demo") => `<a href="/chapter/${slug}-${n}"><b>Chapter</b> ${n}</a>`;

test("wuxiaclick: merges the list pages in number order without other novels", async (t) => {
  mockSite(t, {
    [`${SITE}/novel/demo`]: `${link(10)}${link(2)}${link(5, "other")}<a href="/novel/demo?page=2">2</a><a href="/novel/demo?page=3">3</a>`,
    [`${SITE}/novel/demo?page=2`]: link(2) + link(1),
    [`${SITE}/novel/demo?page=3`]: link(3),
  });
  assert.deepEqual(await tocWuxiaClick(`${SITE}/novel/demo/`), [1, 2, 3, 10].map((n) => ({ url: `${SITE}/chapter/demo-${n}`, title: `Chapter ${n}` })));
});

test("wuxiaclick: a list page that never loads is an error, not a shorter book", async (t) => {
  mockSite(t, { [`${SITE}/novel/demo`]: `${link(1)}<a href="?page=2">2</a>` });
  await assert.rejects(tocWuxiaClick(`${SITE}/novel/demo`), /Incomplete chapter list/);
});

test("wuxiaclick: keeps a chapter 0, and leaves out links without a number", async (t) => {
  mockSite(t, { [`${SITE}/novel/demo`]: `${link(1)}${link(0)}${link("latest")}` });
  assert.deepEqual((await tocWuxiaClick(`${SITE}/novel/demo`)).map((i) => i.title), ["Chapter 0", "Chapter 1"]);
});
