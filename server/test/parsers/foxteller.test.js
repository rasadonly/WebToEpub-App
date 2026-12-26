import test from "node:test";
import assert from "node:assert/strict";
import { bodyFoxteller } from "../../src/parsers/foxteller.js";
import { mockSite, prose, textOf } from "./_harness.js";

const CHAPTER = "https://www.foxteller.com/novel/7/demo/1";
const TOKENS = { A: "%Ra&", B: "%Rc&", C: "%Rb&", D: "%Rd&", E: "%Rf&", F: "%Re&" };
const protect = (html) => Buffer.from(html).toString("base64").replace(/[A-F]/g, (c) => TOKENS[c]);

test("foxteller: requests and decodes the protected chapter text", async (t) => {
  const story = prose("Hidden é");
  const requests = mockSite(t, {
    [CHAPTER]: new Response(`<meta name="csrf-token" content="fake-token"><article>Loading</article><script>let d = '7'; let e = '31';</script>`,
      { headers: { "content-type": "text/html", "set-cookie": "session=fake; Path=/" } }),
    "https://www.foxteller.com/aux_dem": { aux: protect(story) },
  });
  assert.equal(await bodyFoxteller(CHAPTER), `<div>${story}</div>`);
  const post = requests.find((r) => r.method === "POST");
  assert.deepEqual(JSON.parse(post.body), { x1: "7", x2: "31" });
  assert.equal(post.headers.get("x-csrf-token"), "fake-token");
  assert.equal(post.headers.get("cookie"), "session=fake");
});

test("foxteller: falls back to the page text when the request fails", async (t) => {
  mockSite(t, { [CHAPTER]: `<nav>Site menu</nav><article>${prose("Plain")}</article><script>let d = '7'; let e = '31';</script>` });
  const text = textOf(await bodyFoxteller(CHAPTER));
  assert.match(text, /^Plain line 1 .*Plain line 12 /);
  assert.doesNotMatch(text, /Site menu/);
});
