import test from "node:test";
import assert from "node:assert/strict";
import { tocTruyenfull } from "../../src/parsers/truyenfull.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://truyenfull.live/demo";
const list = (...nums) => `<ul class="list-chapter">${nums.map((n) => `<li><a href="/demo/chuong-${n}/">Chương ${n}: Phần ${n}</a></li>`).join("")}</ul>`;
const row = (n) => ({ url: `${BOOK}/chuong-${n}/`, title: `Chương ${n}: Phần ${n}` });

test("truyenfull: joins all list pages in chapter order", async (t) => {
  mockSite(t, {
    [`${BOOK}/`]: `<input id="total-page" value="3">${list(1, 2)}<div class="new"><a href="/other/chuong-99/">Other book</a></div>`,
    [`${BOOK}/trang-2/`]: list(4, 3),
    [`${BOOK}/trang-3/`]: `${list(5)}<ul class="list-chapter"><li><a href="/demo/">Demo</a></li></ul>`,
  });
  assert.deepEqual(await tocTruyenfull(`${BOOK}/chuong-2/`), [1, 2, 3, 4, 5].map(row));
});

test("truyenfull: takes the page count from the page links when there is no total", async (t) => {
  const requests = mockSite(t, {
    [`${BOOK}/`]: `${list(1)}<a href="/demo/trang-2/">2</a>`,
    [`${BOOK}/trang-2/`]: list(2),
  });
  assert.deepEqual(await tocTruyenfull(`${BOOK}/`), [row(1), row(2)]);
  assert.deepEqual(requests.map((r) => r.url), [`${BOOK}/`, `${BOOK}/trang-2/`]);
});

test("truyenfull: a book without chapters is an error", async (t) => {
  mockSite(t, { [`${BOOK}/`]: "<p>Trống</p>" });
  await assert.rejects(tocTruyenfull(`${BOOK}/`), /no chapters found/);
});
