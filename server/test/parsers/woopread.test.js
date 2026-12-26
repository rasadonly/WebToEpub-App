import test from "node:test";
import assert from "node:assert/strict";
import { tocWoopRead } from "../../src/parsers/woopread.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://woopread.com/series/demo";

test("woopread: reads the chapters from the page's embedded data, in number order", async (t) => {
  const data = JSON.stringify([
    { title: "The End", number: 10, slug: "chapter-10-end" },
    { number: 1, slug: "chapter-1" },
    { title: "The Road", number: 2, slug: "chapter-2-road" },
    { title: "Demo", number: 3, slug: "volume-3" },
  ]);
  mockSite(t, { [`${BOOK}/`]: `<a href="/series/other">Other</a><script>self.__next_f.push([1,${JSON.stringify(data)}])</script>` });
  assert.deepEqual(await tocWoopRead(`${BOOK}/`), [
    { url: `${BOOK}/chapter-1`, title: "Chapter 1" },
    { url: `${BOOK}/chapter-2-road`, title: "The Road" },
    { url: `${BOOK}/chapter-10-end`, title: "The End" },
  ]);
});
