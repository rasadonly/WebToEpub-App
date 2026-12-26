import test from "node:test";
import assert from "node:assert/strict";
import { tocCkandaWrites } from "../../src/parsers/ckandawrites.js";
import { mockSite } from "./_harness.js";

const SITE = "https://ckandawrites.online";

test("ckandawrites: turns the newest-first episode list into reading order", async (t) => {
  mockSite(t, {
    [`${SITE}/series/demo/`]: `<a href="/other-chapter-9/">Sidebar</a><div class="eplister"><ul><li><a href="/demo-1-3/">Part 3</a></li>
      <li><a href="/demo-chapter-2/"><span>Part</span> 2</a></li><li><a href="/demo-chapter-1/">Part 1</a></li><li><a href="/donate/">Donate</a></li></ul></div><a href="/other-chapter-3/">Footer</a>`,
  });
  assert.deepEqual(await tocCkandaWrites(`${SITE}/series/demo/`), [
    { url: `${SITE}/demo-chapter-1/`, title: "Part 1" }, { url: `${SITE}/demo-chapter-2/`, title: "Part 2" }, { url: `${SITE}/demo-1-3/`, title: "Part 3" },
  ]);
});

test("ckandawrites: a page without an episode list returns no chapters", async (t) => {
  mockSite(t, { [`${SITE}/about/`]: `<a href="/other-chapter-9/">Sidebar</a>` });
  assert.deepEqual(await tocCkandaWrites(`${SITE}/about/`), []);
});
