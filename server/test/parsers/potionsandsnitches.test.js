import test from "node:test";
import assert from "node:assert/strict";
import { bodyPotionsandsnitches, tocPotionsandsnitches } from "../../src/parsers/potionsandsnitches.js";
import { mockSite, prose, textOf } from "./_harness.js";

const STORY = "https://potionsandsnitches.org/fanfiction/viewstory.php?sid=1151";
const chap = (chapid) => `${STORY}&chapid=${chapid}`;

test("potionsandsnitches: chapters are the chapid links in archive order, other stories left out", async (t) => {
  mockSite(t, {
    [STORY]: `<a href="viewstory.php?sid=1151&amp;chapid=1511">1. The Potion</a>
      <a href="viewstory.php?sid=1151&amp;chapid=1512">2. The Snitch</a>
      <a href="viewstory.php?sid=1151&amp;chapid=1511">Next</a>
      <a href="viewstory.php?sid=1151&amp;chapid=1513&amp;action=printable">Printer</a>
      <a href="viewstory.php?sid=1395&amp;chapid=3538">Other story</a>`,
  });
  // A chapter address as pasted by a reader resolves to the whole book.
  assert.deepEqual(await tocPotionsandsnitches(chap(1511)), [
    { url: chap(1511), title: "1. The Potion" },
    { url: chap(1512), title: "2. The Snitch" },
  ]);
});

test("potionsandsnitches: a warning gate is harvested and kept on every chapter", async (t) => {
  mockSite(t, {
    [STORY]: `<a href="viewstory.php?sid=1151&amp;warning=3">I agree</a>`,
    [`${STORY}&warning=3`]: `<a href="viewstory.php?sid=1151&amp;chapid=1511">One</a>`,
  });
  assert.deepEqual(await tocPotionsandsnitches(STORY), [
    { url: `${chap(1511)}&warning=3`, title: "One" },
  ]);
});

test("potionsandsnitches: a Cloudflare wall is a bounded blocked error, not a churn", async (t) => {
  const wall = () => new Response("<title>Just a moment...</title>challenge-platform", { status: 403 });
  mockSite(t, { [STORY]: wall });
  await assert.rejects(
    tocPotionsandsnitches(STORY),
    (e) => e.blocked === true && /Cloudflare browser check/.test(e.message)
  );
});

test("potionsandsnitches: chapter prose comes from #story", async (t) => {
  mockSite(t, {
    [chap(1511)]: `<div>Site menu</div><div id="story">${prose("Potion")}<script>track()</script></div>`,
  });
  const text = textOf(await bodyPotionsandsnitches(chap(1511)));
  assert.match(text, /^Potion line 1 .*Potion line 12 /);
  assert.doesNotMatch(text, /Site menu|track/);
});

test("potionsandsnitches: an address without a story id is refused", async (t) => {
  mockSite(t, {});
  await assert.rejects(
    tocPotionsandsnitches("https://potionsandsnitches.org/fanfiction/browse.php"),
    /no story id/
  );
});
