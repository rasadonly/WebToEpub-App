import test from "node:test";
import assert from "node:assert/strict";
import { bodyUtopiastories, tocUtopiastories, utopiastoriesRecid } from "../../src/parsers/utopiastories.js";
import { searchUtopiastories, utopiastoriesIndexResults } from "../../src/search/utopiastories.js";
import { mockSite, prose, textOf } from "./_harness.js";

const ASP = "https://utopiastories.com/code/show_story.asp/recid/10039.html";
const PLAIN = "https://utopiastories.com/code/show_story/recid/10039.html";
const PAGE = `<html><head><title>Demo Story :: GaggedUtopia's Story Archive</title></head>
  <body><div><p>Site menu</p></div><div><script>var ad = 1;</script>${prose("Story")}<span>Copyright notice</span></div></body></html>`;

test("utopiastories: recid is read from every address spelling", () => {
  assert.equal(utopiastoriesRecid("https://utopiastories.com/code/show_story.asp?recid=7"), "7");
  assert.equal(utopiastoriesRecid("http://www.utopiastories.com/code/show_story.asp/recid/70410"), "70410");
  assert.equal(utopiastoriesRecid(ASP), "10039");
  assert.equal(utopiastoriesRecid(PLAIN), "10039");
  assert.equal(utopiastoriesRecid("https://utopiastories.com/home.html"), null);
});

test("utopiastories: an old dynamic address resolves to the static mirror story", async (t) => {
  mockSite(t, { [ASP]: PAGE });
  assert.deepEqual(
    await tocUtopiastories("http://www.utopiastories.com/code/show_story.asp/recid/10039"),
    [{ url: ASP, title: "Demo Story" }]
  );
  const text = textOf(await bodyUtopiastories("https://utopiastories.com/code/show_story.asp?recid=10039"));
  assert.match(text, /^Story line 1 .*Story line 12 .*testing\.$/);
  assert.doesNotMatch(text, /Site menu|var ad|Copyright/);
});

test("utopiastories: falls back to the other mirror spelling", async (t) => {
  mockSite(t, { [PLAIN]: PAGE });
  assert.deepEqual(await tocUtopiastories(ASP), [{ url: PLAIN, title: "Demo Story" }]);
});

test("utopiastories: a story the mirror never captured fails honest and restricted", async (t) => {
  mockSite(t, {});
  await assert.rejects(
    tocUtopiastories("https://utopiastories.com/code/show_story.asp?recid=7"),
    (e) => e.restricted === true && /not\s+captured in it/.test(e.message)
  );
});

test("utopiastories: reads a story without paragraph tags, and rejects a page without one", async (t) => {
  const lines = textOf(prose("Plain")).replace(/testing\. /g, "testing.<br>");
  mockSite(t, {
    [ASP]: `<body><div><script>var ad = 1;</script>${lines}</div></body>`,
    "https://utopiastories.com/code/show_story.asp/recid/8.html": "<div>Gone</div>",
  });
  const text = textOf(await bodyUtopiastories(ASP));
  assert.match(text, /^Plain line 1 .*Plain line 12 /);
  assert.doesNotMatch(text, /var ad/);
  await assert.rejects(
    bodyUtopiastories("https://utopiastories.com/code/show_story.asp?recid=8"),
    /prose not found/
  );
});

test("utopiastories search: index pages give real hits and nonsense gives none", async (t) => {
  const index = `<a href="code/show_story.asp/recid/86902.html">Used</a>
    <a href="code/show_story/recid/10039.html">Alisa's Cabin Trip</a>
    <a href="home.html">Home</a>`;
  assert.deepEqual(utopiastoriesIndexResults(index).map((r) => r.title), ["Used", "Alisa's Cabin Trip"]);
  mockSite(t, {
    "https://utopiastories.com/stories.html": index,
    "https://utopiastories.com/home.html": index,
  });
  assert.deepEqual((await searchUtopiastories("Alisa")).map((r) => r.url), [ASP]);
  assert.deepEqual(await searchUtopiastories("zzqx nonsenseword"), []);
});
