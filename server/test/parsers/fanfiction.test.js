import test from "node:test";
import assert from "node:assert/strict";
import { tocFanFiction } from "../../src/parsers/fanfiction.js";
import { mockSite } from "./_harness.js";

const STORY = "https://www.fanfiction.net/s/77/1/Demo-Story";

test("fanfiction: builds the chapter addresses from the chapter menu", async (t) => {
  mockSite(t, {
    [STORY]: `<a href="/s/88/1/Other">Other story</a><select id="chap_select"><option value="1" selected>1. Dawn</option><option value="2">2. Dusk</option></select>
      <select id="chap_select"><option value="1">1. Dawn</option><option value="2">2. Dusk</option></select>`,
  });
  assert.deepEqual(await tocFanFiction(STORY), [
    { url: STORY, title: "1. Dawn" },
    { url: "https://www.fanfiction.net/s/77/2/Demo-Story", title: "2. Dusk" },
  ]);
});

test("fanfiction: a story without a chapter menu is one chapter", async (t) => {
  mockSite(t, { [STORY]: '<div id="profile_top"><b>Demo Story</b></div><a href="/s/88/1/Other">Other story</a>' });
  assert.deepEqual(await tocFanFiction(STORY), [{ url: STORY, title: "Demo Story" }]);
});
