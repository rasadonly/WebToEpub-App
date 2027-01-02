import test from "node:test";
import assert from "node:assert/strict";
import { parseXtruyenToc } from "../../src/parsers/xtruyen.js";

const page = (groups) => `<section id="chapterListSection">${groups}</section>
  <a href="https://xtruyen.vn/truyen/demo/chuong-3/">Chương cuối</a>`;
const group = (loaded, range, items) =>
  `<details class="xt-chap-group" data-loaded="${loaded}"><summary>Chương ${range}</summary>
   <ul class="xt-chap-ul">${items.map((n) => `<li><a href="https://xtruyen.vn/truyen/demo/chuong-${n}/">Chương ${n}: Invented ${n}</a></li>`).join("")}</ul></details>`;

test("xtruyen: TOC reads only chapter groups, sorted by chuong number", () => {
  const list = parseXtruyenToc(page(group(1, "1 - 3", [2, 1, 3])), "https://xtruyen.vn/truyen/demo/");
  assert.deepEqual(list.map((c) => c.url), [1, 2, 3].map((n) => `https://xtruyen.vn/truyen/demo/chuong-${n}/`));
  assert.equal(list[0].title, "Chương 1: Invented 1");
});

test("xtruyen: an unloaded lazy group is incomplete, never a short book", () => {
  assert.throws(
    () => parseXtruyenToc(page(group(1, "1 - 100", [1]) + group(0, "101 - 150", [])), "https://xtruyen.vn/truyen/demo/"),
    /not loaded/
  );
});

test("xtruyen: fewer links than the claimed range is incomplete", () => {
  assert.throws(
    () => parseXtruyenToc(page(group(1, "1 - 95", [1, 2])), "https://xtruyen.vn/truyen/demo/"),
    /only 2 of 95/
  );
});
