import test from "node:test";
import assert from "node:assert/strict";
import { tocTomoTranslations } from "../../src/parsers/tomotranslations.js";
import { mockSite } from "./_harness.js";

const SITE = "https://tomotranslations.com";
const OLD = "https://tomotranslations.wordpress.com";

test("tomotranslations: keeps chapters from both the old and the new address", async (t) => {
  mockSite(t, {
    [`${SITE}/demo/`]: `<a href="${OLD}/2018/01/02/demo-chapter-1/">Chapter 1</a><a href="/2020/03/04/demo-chapter-2/"><b>Chapter</b> 2</a>
      <a href="${OLD}/2018/01/02/demo-chapter-1/">Again</a><a href="/2020/03/05/site-news/">News</a><a href="/chapter-guide/">Guide</a>
      <a href="https://elsewhere.example/2020/01/01/demo-chapter-3/">Elsewhere</a>`,
  });
  assert.deepEqual(await tocTomoTranslations(`${SITE}/demo/`), [
    { url: `${OLD}/2018/01/02/demo-chapter-1/`, title: "Chapter 1" }, { url: `${SITE}/2020/03/04/demo-chapter-2/`, title: "Chapter 2" },
  ]);
});

test("tomotranslations: a page without chapter posts returns none", async (t) => {
  mockSite(t, { [`${SITE}/about/`]: `<a href="/2020/03/05/site-news/">News</a>` });
  assert.deepEqual(await tocTomoTranslations(`${SITE}/about/`), []);
});
