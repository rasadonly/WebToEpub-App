import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { bodyWattpad, tocWattpad } from "../../src/parsers/wattpad.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://www.wattpad.com";
const storyApi = (id) => `${SITE}/api/v3/stories/${id}?fields=id,title,parts(id,title,url)`;
const partApi = (id) => `${SITE}/api/v3/story_parts/${id}?fields=id,title,text`;

test("wattpad: lists the story's parts and serves their text from the whole-book zip", async (t) => {
  const zip = new JSZip();
  zip.file("9001", prose("Zipped"));
  const bytes = await zip.generateAsync({ type: "uint8array" });
  const requests = mockSite(t, {
    [storyApi(55)]: { parts: [{ id: 9001, title: "Opening", url: `${SITE}/9001-opening` }, { id: 9002, title: "" }] },
    [`${SITE}/apiv2/?m=storytext&group_id=55&output=zip`]: new Response(bytes),
  });
  assert.deepEqual(await tocWattpad(`${SITE}/story/55-demo`), [
    { url: `${SITE}/9001-opening`, title: "Opening" },
    { url: `${SITE}/9002`, title: "Chapter 2" },
  ]);
  const before = requests.length;
  assert.match(textOf(await bodyWattpad(`${SITE}/9001-opening`)), /^Zipped line 1 .*Zipped line 12 /);
  assert.equal(requests.length, before);
});

test("wattpad: without the zip, reads the part API and drops share links", async (t) => {
  mockSite(t, {
    [partApi(9101)]: {
      text: `${prose("Part")}<img src="https://img.test/a.jpg?x=1&amp;y=2"><div class="share-tools">Share this</div><a href="mailto:x@example.com">Send</a>`,
    },
  });
  const html = await bodyWattpad(`${SITE}/9101-part`);
  assert.match(textOf(html), /^Part line 1 .*Part line 12 /);
  assert.doesNotMatch(html, /Share this|Send/);
  assert.match(html, /a\.jpg\?x=1&amp;y=2"/); // still valid XML
});

test("wattpad: falls back to the page when the part API fails", async (t) => {
  mockSite(t, { [`${SITE}/9201-part`]: `<nav>Site menu</nav><div class="part-content">${prose("Page")}</div>` });
  const text = textOf(await bodyWattpad(`${SITE}/9201-part`));
  assert.match(text, /^Page line 1 /);
  assert.doesNotMatch(text, /Site menu/);
});

test("wattpad: reports an address without a story, and a story without parts", async (t) => {
  mockSite(t, { [storyApi(56)]: { parts: [] } });
  await assert.rejects(tocWattpad(`${SITE}/user/someone`), /could not extract story ID/);
  await assert.rejects(tocWattpad(`${SITE}/story/56`), /no chapters found/);
});

test("wattpad: a chapter address leads to its story", async (t) => {
  const groupApi = (id) => `${SITE}/api/v3/story_parts/${id}?fields=id,groupId`;
  mockSite(t, {
    [groupApi(9301)]: { id: 9301, groupId: "57" },
    [storyApi(57)]: { parts: [{ id: 9300, title: "Opening" }, { id: 9301, title: "Next" }] },
    [storyApi(9301)]: { parts: [{ id: 1, title: "Someone else's story" }] },
  });
  assert.deepEqual(await tocWattpad(`${SITE}/9301-next`), [
    { url: `${SITE}/9300`, title: "Opening" },
    { url: `${SITE}/9301`, title: "Next" },
  ]);
  await assert.rejects(tocWattpad(`${SITE}/9302-gone`), /could not find the story for this chapter/);
});
