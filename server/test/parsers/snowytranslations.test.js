import test from "node:test";
import assert from "node:assert/strict";
import { bodySnowyTranslations, tocSnowyTranslations } from "../../src/parsers/snowytranslations.js";
import { mockSite, prose, textOf } from "./_harness.js";

const SITE = "https://snowytranslations.com";
const BOOK = `${SITE}/series/demo/`;
const post = (n) => `${SITE}/2024/05/0${n}/demo-${n}/`;

test("snowytranslations: lists the index and numbers the teaser entries", async (t) => {
  mockSite(t, {
    [BOOK]: `<aside><a href="${post(9)}">Recent post</a></aside><div class="gp-auto-toc">
      <a href="${post(1)}">Chapter 1 Snow</a><a href="${post(2)}">Read advanced chapters</a><a href="${post(2)}">Again</a>
      <a href="${post(3)}">Chapter 3 Ice</a><a href="${post(4)}">Next</a><a href="${SITE}/about/">About</a></div>`,
  });
  assert.deepEqual(await tocSnowyTranslations(BOOK), [
    { url: post(1), title: "Chapter 1 Snow" }, { url: post(2), title: "Chapter 2" }, { url: post(3), title: "Chapter 3 Ice" },
  ]);
});

test("snowytranslations: older series list their chapters in the post itself", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="${post(9)}">Recent post</a><div class="entry-content">${[1, 2, 3].map((n) => `<a href="${post(n)}">Part ${n}</a>`).join("")}</div>`,
    [`${SITE}/about/`]: "<p>About</p>",
  });
  assert.deepEqual(await tocSnowyTranslations(BOOK), [1, 2, 3].map((n) => ({ url: post(n), title: `Part ${n}` })));
  await assert.rejects(tocSnowyTranslations(`${SITE}/about/`), /no chapter list found/);
});

test("snowytranslations: removes the title echo, navigation and promo", async (t) => {
  mockSite(t, {
    [post(1)]: `<div class="entry-content"><div class="gp-chapter-toc-container">Dropdown</div><p>Chapter 1 Snow</p>${prose("Story")}
      <p><a href="https://members.example/">Read advanced chapters</a></p><div class="code-block">Advert</div><div class="gp-chapter-navigation">Next</div></div>`,
  });
  const text = textOf(await bodySnowyTranslations(post(1)));
  assert.match(text, /^Story line 1 .*Story line 12 .*testing\.$/);
  assert.doesNotMatch(text, /Dropdown|Chapter 1|advanced|Advert|Next/);
});
