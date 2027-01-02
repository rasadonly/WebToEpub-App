import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mockSite, prose, textOf } from "./_harness.js";

// Fake key turns the Firecrawl fallback on; the wall test's session
// answers with the challenge page too, so the bounded error must surface.
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "crushnovel-test-"));
process.env.FIRECRAWL_API_KEY = "fake-key-for-tests";
process.env.JOB_STATE_DIR = stateDir;
test.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
const { bodyCrushnovel } = await import("../../src/parsers/crushnovel.js");

const CHAPTER = "https://crushnovelpo.blog/read/demo-book/chapter-1";
const TARGET = "https://crushread.com/read/demo-book/chapter-1";
const WALL = `<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>`;

function browserSession(reply) {
  return {
    "https://api.firecrawl.dev/v2/scrape": { data: { metadata: { scrapeId: "s1" } } },
    "https://api.firecrawl.dev/v2/scrape/s1/interact": ({ body, method }) => {
      if (method === "DELETE") return {};
      const urls = JSON.parse(body).code.match(/const items = (\[.*?\]);/)?.[1];
      const result = urls
        ? JSON.parse(urls).map(({ url }) => ({ url, status: 200, wall: false, html: reply(url) }))
        : { unlocked: true, len: 5000 };
      return { result: JSON.stringify(result) };
    },
  };
}

test("crushnovel: chapter content via the first fast route, host normalised", async (t) => {
  const requests = mockSite(t, {
    [TARGET]: `<nav>Premium</nav><div class="chapter-content">${prose("Claimed")}</div>`,
  });
  const html = await bodyCrushnovel(CHAPTER);
  assert.match(textOf(html), /Claimed line 1/);
  assert.ok(requests.every((r) => !r.url.includes("crushnovelpo.blog")));
  assert.ok(!requests.some((r) => r.url.includes("firecrawl")));
});

test("crushnovel: walled routes + walled session fail bounded, not paced for minutes", async (t) => {
  mockSite(t, {
    [TARGET]: new Response(WALL, { status: 403, headers: { "content-type": "text/html" } }),
    ...browserSession(() => WALL),
  });
  const started = Date.now();
  await assert.rejects(
    bodyCrushnovel(CHAPTER),
    (e) => e.blocked === true && e.chapterRouteBounded === true && /Cloudflare/.test(e.message)
  );
  // Harness speeds timers 50x; the real budget is 24 s, so anything
  // remotely near the old 75-240 s paced hang would blow this bound.
  assert.ok(Date.now() - started < 10_000, "bounded chapter route");
});

test("crushnovel: browser session rescues a walled chapter", async (t) => {
  mockSite(t, {
    [TARGET]: new Response(WALL, { status: 403, headers: { "content-type": "text/html" } }),
    ...browserSession(() => `<div class="chapter-content">${prose("Rescued")}</div>`),
  });
  assert.match(textOf(await bodyCrushnovel(CHAPTER)), /Rescued line 1/);
});

test("crushnovel: a premium lock inside the content block is locked, not prose", async (t) => {
  mockSite(t, {
    [TARGET]: `<div class="chapter-content"><p>${"Teaser sentence. ".repeat(15)}</p><p>Unlock this chapter with Premium to continue reading.</p></div>`,
  });
  await assert.rejects(bodyCrushnovel(CHAPTER), (e) => e.lockedChapter === true);
});
