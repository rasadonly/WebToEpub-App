import test from "node:test";
import assert from "node:assert/strict";
import { tocCrescentMoon } from "../../src/parsers/crescentmoon.js";
import { mockSite } from "./_harness.js";

const SITE = "https://crescentmoon.blog";

test("crescentmoon: names each link after the chapter heading above it", async (t) => {
  mockSite(t, {
    [`${SITE}/demo/`]: `<p><a href="/2024/01/01/teaser/">Teaser outside the text</a></p>
      <div class="entry-content">
        <p><a href="/about/">About</a></p>
        <p>Chapter 1 : Arrival</p>
        <p><a href="/2024/01/02/demo-1-1/">Part 1</a> <a href="/2024/01/03/demo-1-2/">Part 2</a></p>
        <p><a href="/2024/01/04/demo-2/">Chapter 2 : Departure</a></p>
        <p><a href="/2024/01/04/demo-2/">Read again</a> <a href="/donate/">Donate</a></p>
      </div>`,
  });
  assert.deepEqual(await tocCrescentMoon(`${SITE}/demo/`), [
    { url: `${SITE}/2024/01/02/demo-1-1/`, title: "Chapter 1 : Arrival (Part 1)" },
    { url: `${SITE}/2024/01/03/demo-1-2/`, title: "Chapter 1 : Arrival (Part 2)" },
    { url: `${SITE}/2024/01/04/demo-2/`, title: "Chapter 2 : Departure" },
  ]);
});

test("crescentmoon: links before any heading keep their own text", async (t) => {
  mockSite(t, { [`${SITE}/demo/`]: `<ul><li><a href="/chapter-1/">Prologue</a></li><li><a href="/contact/">Contact</a></li></ul>` });
  assert.deepEqual(await tocCrescentMoon(`${SITE}/demo/`), [{ url: `${SITE}/chapter-1/`, title: "Prologue" }]);
});

test("crescentmoon: part lists nested under a heading keep a clean chapter name", async (t) => {
  mockSite(t, {
    [`${SITE}/demo/`]: `<ul><li>Chapter 1 : Arrival<ul><li><a href="/2024/01/01/a/">Part 1</a></li><li><a href="/2024/01/02/b/">Part 2</a></li></ul></li></ul>`,
  });
  assert.deepEqual((await tocCrescentMoon(`${SITE}/demo/`)).map((i) => i.title), ["Chapter 1 : Arrival (Part 1)", "Chapter 1 : Arrival (Part 2)"]);
});

test("crescentmoon: keeps every part linked beside its heading", async (t) => {
  mockSite(t, {
    [`${SITE}/demo/`]: `<p>Chapter 1 : Arrival <a href="/2024/01/01/a/">Part 1</a> <a href="/2024/01/02/b/">Part 2</a> <a href="/donate/">Donate</a></p>`,
  });
  assert.deepEqual(await tocCrescentMoon(`${SITE}/demo/`), [
    { url: `${SITE}/2024/01/01/a/`, title: "Chapter 1 : Arrival (Part 1)" },
    { url: `${SITE}/2024/01/02/b/`, title: "Chapter 1 : Arrival (Part 2)" },
  ]);
});
