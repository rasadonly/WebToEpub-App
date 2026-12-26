import test from "node:test";
import assert from "node:assert/strict";
import { tocZirusMusings } from "../../src/parsers/zirusmusings.js";
import { mockSite } from "./_harness.js";

const SERIES = "https://zirusmusings.net/series/demo";
const entry = (chapter, volume = 1, series = "demo") => `{"series":"${series}","volume":${volume}, "chapter":"${chapter}"}`;

test("zirusmusings: reads this series from the page data, side stories first", async (t) => {
  mockSite(t, {
    [SERIES]: `<a href="/series/other">Other</a><script>[${[entry("10"), entry("2"), entry("0-02", 0), entry("0-01", 0), entry("2"), entry("3", 1, "other")].join(",")}]</script>`,
  });
  assert.deepEqual(await tocZirusMusings(SERIES), [
    { url: `${SERIES}/0-01`, title: "Omake 0-01" },
    { url: `${SERIES}/0-02`, title: "Omake 0-02" },
    { url: `${SERIES}/2`, title: "Chapter 2" },
    { url: `${SERIES}/10`, title: "Chapter 10" },
  ]);
});

test("zirusmusings: a chapter in parts stays next to its number", async (t) => {
  mockSite(t, { [SERIES]: [entry("12-2"), entry("13"), entry("12-1"), entry("1"), entry("12"), entry("0-01", 0)].join(",") });
  assert.deepEqual((await tocZirusMusings(SERIES)).map((i) => i.url.split("/").pop()), ["0-01", "1", "12", "12-1", "12-2", "13"]);
});
