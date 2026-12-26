import test from "node:test";
import assert from "node:assert/strict";
import { tocTouchFluffyTail } from "../../src/parsers/touchfluffytail.js";
import { mockSite } from "./_harness.js";

const STORY = "https://touchfluffytail.org/story/demo";

test("touchfluffytail: a story is one chapter named after its heading", async (t) => {
  mockSite(t, { [STORY]: `<html><head><title>Site name</title></head><body><h1> Demo <em>Story</em></h1><a href="/story/other">Other story</a></body></html>` });
  assert.deepEqual(await tocTouchFluffyTail(`${STORY}#part2`), [{ url: STORY, title: "Demo Story" }]);
});

test("touchfluffytail: without a heading the page title is used", async (t) => {
  mockSite(t, { [STORY]: "<html><head><title>Demo page</title></head><body><p>Text</p></body></html>" });
  assert.deepEqual(await tocTouchFluffyTail(STORY), [{ url: STORY, title: "Demo page" }]);
});
