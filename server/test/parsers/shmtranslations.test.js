import test from "node:test";
import assert from "node:assert/strict";
import { tocShmTranslations } from "../../src/parsers/shmtranslations.js";
import { mockSite } from "./_harness.js";

const SITE = "https://shmtranslations.com";
const BOOK = `${SITE}/demo/`;

test("shmtranslations: lists each chapter post once, in number order", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="${SITE}/2024/01/10/chapter-10-end/"><b>Chapter 10</b></a><a href="${SITE}/2024/01/02/chapter-2-road/">Chapter 2</a>
      <a href="https://www.shmtranslations.com/2024/01/02/chapter-2-road/">Chapter 2 again</a><a href="${SITE}/chapter-list/">All lists</a><a href="${SITE}/about/">About</a>`,
  });
  assert.deepEqual(await tocShmTranslations(BOOK), [
    { url: `${SITE}/2024/01/02/chapter-2-road/`, title: "Chapter 2" },
    { url: `${SITE}/2024/01/10/chapter-10-end/`, title: "Chapter 10" },
  ]);
});

test("shmtranslations: a page without chapters returns none", async (t) => {
  mockSite(t, { [BOOK]: `<a href="${SITE}/about/">About</a>` });
  assert.deepEqual(await tocShmTranslations(BOOK), []);
});
