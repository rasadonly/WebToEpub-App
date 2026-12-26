import test from "node:test";
import assert from "node:assert/strict";
import { tocMasseffect2 } from "../../src/parsers/masseffect2.js";
import { mockSite, prose } from "./_harness.js";

const SITE = "https://masseffect2.example";
const PREV = "Предыдущая глава";
const NEXT = "Следующая глава";
const chapter = (num, links) => `<html><head><title>Demo. ${num}</title></head><body><div itemprop="articleBody">${prose("Text")}</div>${links.map(([id, label]) => `<a href="/publ/${id}">${label}</a>`).join("")}</body></html>`;

test("masseffect2: follows links both ways and orders by chapter number", async (t) => {
  const requests = mockSite(t, {
    [`${SITE}/publ/1-2-3-10`]: chapter("30.2", [["1-2-3-11", PREV], ["1-2-3-12", NEXT], ["1-2-3-50", "Other story"]]),
    [`${SITE}/publ/1-2-3-11`]: chapter("30.1", [["1-2-9-99", PREV], ["1-2-3-10", NEXT]]),
    [`${SITE}/publ/1-2-3-12`]: chapter("30.5", [["1-2-3-10", PREV], ["1-2-3-13", NEXT]]),
    [`${SITE}/publ/1-2-3-13`]: `<div itemprop="articleBody">Stub</div>`,
  });
  const items = await tocMasseffect2(`${SITE}/publ/1-2-3-10`);
  assert.deepEqual(items, [
    { url: `${SITE}/publ/1-2-3-11`, title: "Demo. 30.1" },
    { url: `${SITE}/publ/1-2-3-10`, title: "Demo. 30.2" },
    { url: `${SITE}/publ/1-2-3-12`, title: "Demo. 30.5" },
  ]);
  assert.ok(!requests.some((r) => /-(50|99)$/.test(r.url)));
});

test("masseffect2: an address without a chapter id is an error", async () => {
  await assert.rejects(tocMasseffect2(`${SITE}/forum/1`), /no \/publ\/ chapter id/);
});
