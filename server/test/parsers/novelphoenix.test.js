import test from "node:test";
import assert from "node:assert/strict";
import { tocNovelphoenix } from "../../src/parsers/novelphoenix.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://novelphoenix.com/novel/demo";
const list = (from, to) => `<ul class="chapter-list">${Array.from({ length: to - from + 1 }, (_, i) => `<li><a href="/novel/demo/chapter-${from + i}"><strong class="chapter-title">Part ${from + i}</strong><time>2 days ago</time></a></li>`).join("")}</ul>`;

test("novelphoenix: reads every full list page and stops at a short one", async (t) => {
  const requests = mockSite(t, {
    [`${BOOK}/chapters?page=1`]: `<a href="/novel/demo/chapter-999">Latest</a>${list(1, 100)}`,
    [`${BOOK}/chapters?page=2`]: list(101, 102),
  });
  const items = await tocNovelphoenix(`${BOOK}/chapters`);
  assert.deepEqual(items, Array.from({ length: 102 }, (_, i) => ({ url: `${BOOK}/chapter-${i + 1}`, title: `Part ${i + 1}` })));
  assert.ok(!requests.some((r) => r.url.endsWith("page=3")));
});

test("novelphoenix: a book with no chapters is an error", async (t) => {
  mockSite(t, { [`${BOOK}/chapters?page=1`]: `<p>Coming soon</p>` });
  await assert.rejects(tocNovelphoenix(BOOK), /no chapters found/);
});
