import test from "node:test";
import assert from "node:assert/strict";
import { bodyEfiction, efictionGate, tocEfiction } from "../../src/parsers/efiction.js";
import { mockSite, prose, textOf } from "./_harness.js";

const STORY = "https://archive.example.com/viewstory.php?sid=42";

test("efiction: the chapter menu wins over links, and other stories are left out", async (t) => {
  mockSite(t, {
    [STORY]: `<select name="chapter"><option value="1">1. Dawn</option><option value="2">2. Noon</option></select>
      <a href="viewstory.php?sid=42&amp;chapter=3">Dusk</a>
      <a href="viewstory.php?sid=42&amp;chapter=2">Next</a>
      <a href="viewstory.php?action=printable&amp;sid=42&amp;chapter=4">Printer</a>
      <a href="viewstory.php?sid=99&amp;chapter=5">Other story</a>`,
  });
  assert.deepEqual(await tocEfiction(STORY), [
    { url: `${STORY}&chapter=1`, title: "Dawn" },
    { url: `${STORY}&chapter=2`, title: "Noon" },
    { url: `${STORY}&chapter=3`, title: "Dusk" },
  ]);
});

test("efiction: a story behind a warning page keeps the consent on every chapter", async (t) => {
  mockSite(t, {
    [STORY]: `<a href="viewstory.php?sid=42&amp;warning=3">I agree</a>`,
    [`${STORY}&warning=3`]: `<a href="viewstory.php?sid=42&amp;chapter=2">Two</a><a href="viewstory.php?sid=42&amp;chapter=1">One</a>`,
  });
  assert.deepEqual(await tocEfiction(STORY), [
    { url: `${STORY}&chapter=1&warning=3`, title: "One" },
    { url: `${STORY}&chapter=2&warning=3`, title: "Two" },
  ]);
});

test("efiction: consent is only read from this story's own link", () => {
  assert.equal(efictionGate('<a href="viewstory.php?sid=7&amp;ageconsent=ok&amp;warning=2">x</a>', "7"), "&ageconsent=ok&warning=2");
  assert.equal(efictionGate('<a href="viewstory.php?sid=8&amp;warning=2">x</a>', "7"), "");
});

test("efiction: an address without a story id is refused", async (t) => {
  mockSite(t, {});
  await assert.rejects(tocEfiction("https://archive.example.com/browse.php"), /no story id/);
});

test("efiction: a chapter behind a warning page is fetched again with consent", async (t) => {
  mockSite(t, {
    [`${STORY}&chapter=1`]: `<a href="viewstory.php?sid=42&amp;warning=3">I agree</a>`,
    [`${STORY}&chapter=1&warning=3`]: `<div>Site menu</div><div id="story">${prose("Story")}<script>track()</script></div>`,
  });
  const text = textOf(await bodyEfiction(`${STORY}&chapter=1`));
  assert.match(text, /^Story line 1 .*Story line 12 /);
  assert.doesNotMatch(text, /Site menu|track/);
});

test("efiction: siye and whofic keep only the prose of their own layouts", async (t) => {
  const siye = "http://www.siye.co.uk/viewstory.php?sid=5&chapter=1";
  const whofic = "https://www.whofic.com/viewstory.php?sid=6&chapter=1";
  mockSite(t, {
    [siye]: `<table><tr><td>Menu<table><tr><td>Links</td><td>${prose("Siye")}</td></tr></table></td></tr></table>`,
    [whofic]: `<div class="col-12 box BGWhite"><form><select name="chapter"><option>Chapter list</option></select></form><span>${prose("Whofic")}</span></div>`,
  });
  const a = textOf(await bodyEfiction(siye));
  assert.match(a, /^Siye line 1 .*Siye line 12 /);
  assert.doesNotMatch(a, /Menu|Links/);
  const b = textOf(await bodyEfiction(whofic));
  assert.match(b, /^Whofic line 1 .*Whofic line 12 /);
  assert.doesNotMatch(b, /Chapter list/);
});

test("efiction: a one-chapter story without a chapter menu is its own chapter", async (t) => {
  mockSite(t, { [STORY]: `<div id="pagetitle"><a href="viewstory.php?sid=42">Lone Tale</a> by <a href="viewuser.php?uid=1">A. Writer</a></div><div id="story">${prose("Story")}</div>` });
  assert.deepEqual(await tocEfiction(STORY), [{ url: STORY, title: "Lone Tale" }]);
  assert.match(textOf(await bodyEfiction(STORY)), /^Story line 1 /);
});

test("efiction: a page with neither chapters nor a story is an error", async (t) => {
  mockSite(t, { [STORY]: '<div id="story">Not found</div>' });
  await assert.rejects(tocEfiction(STORY), /no chapters found/);
});

test("efiction: erosnsappho age interstitial harvests warning and gates chapters", async (t) => {
  const story = "https://erosnsappho.sycophanthex.com/viewstory.php?sid=3234";
  mockSite(t, {
    [story]: `<div id="storyerror">confirm</div><a href="viewstory.php?sid=3234&amp;warning=18">I agree</a>`,
    [`${story}&warning=18`]: `<a href="viewstory.php?sid=3234&amp;chapter=1">Chapter 1</a>`,
    [`${story}&chapter=1`]: `<div id="storyerror">confirm</div><a href="viewstory.php?sid=3234&amp;warning=18">I agree</a>`,
    [`${story}&chapter=1&warning=18`]: `<div id="story">${prose("Story")}</div>`,
  });
  assert.deepEqual(await tocEfiction(story), [
    { url: `${story}&chapter=1&warning=18`, title: "Chapter 1" },
  ]);
  assert.match(textOf(await bodyEfiction(`${story}&chapter=1`)), /^Story line 1 /);
});

test("efiction: consent harvests from a proxy-encoded href too", () => {
  assert.equal(
    efictionGate('<a href="https://proxy.example/api/proxy?url=https%3A%2F%2Ferosnsappho.sycophanthex.com%2Fviewstory.php%3Fsid%3D3234%26warning%3D18">x</a>', "3234"),
    "&warning=18"
  );
});
