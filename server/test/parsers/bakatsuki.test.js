import test from "node:test";
import assert from "node:assert/strict";
import { tocBakaTsuki } from "../../src/parsers/bakatsuki.js";
import { mockSite } from "./_harness.js";

const WIKI = "https://www.baka-tsuki.org/project/index.php?title=";
const link = (title, label) => `<a href="/project/index.php?title=${title}">${label}</a>`;

test("bakatsuki: lists chapter subpages and labels them with their volume", async (t) => {
  mockSite(t, {
    [`${WIKI}Demo_Saga`]: `${link("Demo_Saga:Volume1_Sidebar", "Sidebar")}<div class="mw-parser-output">
      ${link("Demo_Saga:Volume1_Prologue", "Prologue")}${link("Demo_Saga:Volume1_Chapter_1", "")}
      ${link("Demo_Saga:Volume1_Prologue", "Prologue again")}${link("Demo_Saga:Side_Story", "Side Story")}
      ${link("Demo_Saga:Volume_1", "Whole volume")}${link("Demo_Saga:Volume1_All", "Full Text")}
      ${link("Demo_Saga:Volume1_Illustrations", "Pictures")}${link("Demo_Saga:Registration_Page", "Join")}
      ${link("Demo_Saga:Volume1_Epilogue&amp;action=edit", "Edit")}${link("Other_Saga:Volume1_Chapter_1", "Other")}
    </div>`,
  });
  assert.deepEqual(await tocBakaTsuki(`${WIKI}Demo_Saga`), [
    { url: `${WIKI}Demo_Saga:Volume1_Prologue`, title: "Volume 1 – Prologue" },
    { url: `${WIKI}Demo_Saga:Volume1_Chapter_1`, title: "Volume 1 – Chapter 1" },
    { url: `${WIKI}Demo_Saga:Side_Story`, title: "Side Story" },
  ]);
});

test("bakatsuki: understands links rewritten by a proxy", async (t) => {
  const target = encodeURIComponent(`${WIKI}Demo:Volume2_Chapter_3`);
  mockSite(t, { [`${WIKI}Demo`]: `<div class="mw-parser-output"><a href="/api/proxy?url=${target}">Chapter 3</a></div>` });
  assert.deepEqual(await tocBakaTsuki(`${WIKI}Demo`), [{ url: `${WIKI}Demo:Volume2_Chapter_3`, title: "Volume 2 – Chapter 3" }]);
});

test("bakatsuki: an address without a page title returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocBakaTsuki("https://www.baka-tsuki.org/project/index.php"), []);
  assert.equal(requests.length, 0);
});
