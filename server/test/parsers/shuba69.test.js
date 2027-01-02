import test from "node:test";
import assert from "node:assert/strict";
import { body69shuba, toc69shuba } from "../../src/parsers/shuba69.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://www.69shuba.com";
// The catalogue menu is newest first; a protected row is a span, not a link.
const CATALOGUE = `<div id="catalog"><ul>` +
  `<li><span class="protected-chapter-link">Locked</span></li>` +
  `<li><a href="/txt/88/2"> Two </a></li><li><a href="/txt/88/1">One</a></li>` +
  `<li><a href="/txt/88/1">One again</a></li><li><a href="/login">Sign in</a></li></ul></div>`;

test("69shuba: a pasted catalogue lists oldest first, without site or locked rows", async (t) => {
  mockSite(t, { [`${SITE}/book/88/`]: `<a href="/txt/99/1">Other book</a>${CATALOGUE}` });
  assert.deepEqual(await toc69shuba(`${SITE}/book/88/`), [
    { url: `${SITE}/txt/88/1`, title: "One" },
    { url: `${SITE}/txt/88/2`, title: "Two" },
  ]);
});

test("69shuba: a book page follows its catalogue link, not its latest list", async (t) => {
  mockSite(t, {
    [`${SITE}/book/88.htm`]: `<div id="catalog"><ul><li><a href="/txt/88/2">Two</a></li></ul></div><a class="more-btn" href="/book/88/">All chapters</a>`,
    [`${SITE}/book/88/`]: CATALOGUE,
  });
  assert.deepEqual((await toc69shuba(`${SITE}/book/88.htm`)).map((i) => i.title), ["One", "Two"]);
});

test("69shuba: the Cloudflare wall is one bounded honest error, not an empty list", async (t) => {
  mockSite(t, { [`${SITE}/book/88.htm`]: new Response("Just a moment...", { status: 403 }), [`${SITE}/txt/88/1`]: new Response("Just a moment...", { status: 403 }) });
  await assert.rejects(toc69shuba(`${SITE}/book/88.htm`), (e) => e.blocked === true && /blocks server-side fetching/.test(e.message));
  await assert.rejects(body69shuba(`${SITE}/txt/88/1`), (e) => e.blocked === true);
});

test("69shuba: reads only the chapter text", async (t) => {
  mockSite(t, { [`${SITE}/txt/88/1`]: `<div>Site menu</div><div class="txtnav"><div class="txtinfo">Meta</div>${prose("Story")}<div class="bottom-ad">Ad</div><script>track()</script></div>` });
  const text = textOf(await body69shuba(`${SITE}/txt/88/1`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|Meta|Ad|track/);
});
