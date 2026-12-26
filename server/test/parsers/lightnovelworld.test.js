import test from "node:test";
import assert from "node:assert/strict";
import { tocLightNovelWorld } from "../../src/parsers/lightnovelworld.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://lightnovelworld.example/novel/demo";
const list = (...ns) => `<a href="/novel/other/chapter-9">Other</a><ul class="chapter-list">${ns.map((n) => `<li><a href="/novel/demo/chapter-${n}"><b>${n}</b><span class="chapter-title">Chapter ${n}</span><i>1 day ago</i></a></li>`).join("")}</ul>`;

test("lightnovelworld: joins every list page in order", async (t) => {
  mockSite(t, {
    [`${BOOK}/chapters`]: `${list(1, 2)}<div class="pagination"><a href="?page=2">2</a><a href="?page=3">Last</a></div>`,
    [`${BOOK}/chapters?page=2`]: list(2, 3),
    [`${BOOK}/chapters?page=3`]: list(4),
  });
  assert.deepEqual(await tocLightNovelWorld(`${BOOK}/chapters?page=2`), [1, 2, 3, 4].map((n) => ({ url: `${BOOK}/chapter-${n}`, title: `Chapter ${n}` })));
});

test("lightnovelworld: a list page that cannot be loaded fails instead of shortening the book", async (t) => {
  mockSite(t, { [`${BOOK}/chapters`]: `${list(1)}<div class="pagination"><a href="?page=2">2</a></div>` });
  await assert.rejects(tocLightNovelWorld(BOOK), /Incomplete chapter list/);
});
