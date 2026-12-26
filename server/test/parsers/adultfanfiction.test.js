import test from "node:test";
import assert from "node:assert/strict";
import { tocAdultFanfiction } from "../../src/parsers/adultfanfiction.js";
import { mockSite } from "./_harness.js";

const STORY = "https://anime.adult-fanfiction.org/story.php?no=600";

test("adultfanfiction: lists the chapter menu from any chapter address", async (t) => {
  mockSite(t, {
    [STORY]: `<select class="chapter-select"><option value="">Jump to</option><option value="1">1 - Arrival</option><option value="2"></option><option value="1">Again</option></select>
      <select class="theme"><option value="9">Dark</option></select><a href="story.php?no=601">Other story</a>`,
  });
  assert.deepEqual(await tocAdultFanfiction(`${STORY}&chapter=2`), [
    { url: `${STORY}&chapter=1`, title: "1 - Arrival" }, { url: `${STORY}&chapter=2`, title: "Chapter 2" },
  ]);
});

test("adultfanfiction: a missing story number or menu is an error", async (t) => {
  mockSite(t, { [STORY]: "<p>Removed</p>" });
  await assert.rejects(tocAdultFanfiction("https://anime.adult-fanfiction.org/story.php"), /no story number/);
  await assert.rejects(tocAdultFanfiction(STORY), /no chapters found/);
});
