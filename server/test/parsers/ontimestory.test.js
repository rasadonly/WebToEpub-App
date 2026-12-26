import test from "node:test";
import assert from "node:assert/strict";
import { tocOntimestory } from "../../src/parsers/ontimestory.js";
import { mockSite } from "./_harness.js";

const SITE = "https://ontimestory.eu";

test("ontimestory: lists the series' chapters by number, without comment links or repeats", async (t) => {
  const link = (path, title) => `<a href="${SITE}/2024/05/${path}">${title}</a>`;
  mockSite(t, {
    [`${SITE}/demo/`]: [
      link("demo-chapter-10/", "Chapter 10"), link("demo-chapter-2-2/", "Chapter 2.2"), link("demo-chapter-2-1/#comment-8", "Chapter 2.1"),
      link("demo-chapter-2-1/", "Again"), link("demo-chapter-1/", "Chapter 1"), link("other-chapter-1/", "Other book"), `<a href="${SITE}/demo/?page=2">2</a>`,
    ].join(""),
  });
  assert.deepEqual(await tocOntimestory(`${SITE}/demo/`), [["1", "1"], ["2-1", "2.1"], ["2-2", "2.2"], ["10", "10"]]
    .map(([slug, n]) => ({ url: `${SITE}/2024/05/demo-chapter-${slug}/`, title: `Chapter ${n}` })));
});

test("ontimestory: a page without chapters returns none", async (t) => {
  mockSite(t, { [`${SITE}/demo/`]: `<a href="/about/">About</a>` });
  assert.deepEqual(await tocOntimestory(`${SITE}/demo/`), []);
});
