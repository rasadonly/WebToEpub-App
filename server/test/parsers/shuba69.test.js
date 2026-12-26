import test from "node:test";
import assert from "node:assert/strict";
import { body69shuba, toc69shuba } from "../../src/parsers/shuba69.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://www.69shuba.com";

test("69shuba: lists the catalogue once, without site links", async (t) => {
  mockSite(t, { [`${SITE}/book/88/`]: `<a href="/txt/99/1">Other book</a><div id="catalog"><a href="/txt/88/1">One</a><a href="/txt/88/2"> Two </a><a href="/txt/88/1">One again</a><a href="/login">Sign in</a></div>` });
  assert.deepEqual(await toc69shuba(`${SITE}/book/88/`), [
    { url: `${SITE}/txt/88/1`, title: "One" },
    { url: `${SITE}/txt/88/2`, title: "Two" },
  ]);
});

test("69shuba: finds the catalogue from another address of the same book", async (t) => {
  mockSite(t, {
    [`${SITE}/book/88.htm`]: "<p>Summary only</p>",
    [`${SITE}/txt/88/`]: `<dl><dd><a href="/txt/88/1">One</a></dd></dl>`,
  });
  assert.deepEqual(await toc69shuba(`${SITE}/book/88.htm`), [{ url: `${SITE}/txt/88/1`, title: "One" }]);
});

test("69shuba: reads only the chapter text", async (t) => {
  mockSite(t, { [`${SITE}/txt/88/1`]: `<div>Site menu</div><div id="content">${prose("Story")}<script>track()</script></div>` });
  const text = textOf(await body69shuba(`${SITE}/txt/88/1`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|track/);
});
