import test from "node:test";
import assert from "node:assert/strict";
import { bodyIxdzs8 } from "../../src/parsers/ixdzs8.js";
import { mockSite, prose, textOf } from "./_harness.js";

const CHAPTER = "https://ixdzs8.com/read/1/p1.html";
const page = (count) => `<body><nav>Site menu</nav><article class="page-content"><h3>Page tools</h3><section>${prose("Story", count)}<script>track()</script></section></article></body>`;

test("ixdzs8: passes the browser check with its token and cookie", async (t) => {
  mockSite(t, {
    [CHAPTER]: new Response(`<script>let token = "a+b";</script>`, { headers: { "content-type": "text/html", "set-cookie": "session=demo; Path=/" } }),
    [`${CHAPTER}?challenge=a%2Bb`]: ({ headers }) => (headers.get("cookie") === "session=demo" ? page(60) : "Denied"),
  });
  const text = textOf(await bodyIxdzs8(CHAPTER));
  assert.match(text, /^Story line 1 .*Story line 60 /);
  assert.doesNotMatch(text, /Site menu|Page tools|track/);
});

test("ixdzs8: reads a short chapter that needs no check", async (t) => {
  const requests = mockSite(t, { [CHAPTER]: page(5) });
  const text = textOf(await bodyIxdzs8(CHAPTER));
  assert.match(text, /^Story line 1 .*Story line 5 /);
  assert.doesNotMatch(text, /Site menu|Page tools/);
  assert.ok(requests.every((r) => r.url === CHAPTER));
});
