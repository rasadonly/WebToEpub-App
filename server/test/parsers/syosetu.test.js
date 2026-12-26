import test from "node:test";
import assert from "node:assert/strict";
import { tocNovel18, tocSyosetu } from "../../src/parsers/syosetu.js";
import { mockSite } from "./_harness.js";

const row = (n) => `<a class="p-eplist__subtitle" href="/n1234ab/${n}/">第${n}話</a>`;

test("syosetu: reads every page of the episode list until the site answers 404", async (t) => {
  const book = "https://ncode.syosetu.com/n1234ab/";
  mockSite(t, {
    [book]: `<a href="/n9999zz/1/">Other book</a>${row(1)}${row(2)}`,
    [`${book}?p=2`]: row(3),
  });
  assert.deepEqual(await tocSyosetu(`${book}2/`), [1, 2, 3].map((n) => ({ url: `${book}${n}/`, title: `第${n}話` })));
});

test("syosetu: novel18 reads the older list layout from its own host", async (t) => {
  const book = "https://novel18.syosetu.com/n1234ab/";
  mockSite(t, {
    [book]: `<a href="/about/">About</a><dl class="novel_sublist2"><dd class="subtitle"><a href="/n1234ab/1/">One</a></dd></dl><dl class="novel_sublist2"><dd class="subtitle"><a href="/n1234ab/2/">Two</a></dd></dl>`,
  });
  assert.deepEqual(await tocNovel18(book), [{ url: `${book}1/`, title: "One" }, { url: `${book}2/`, title: "Two" }]);
});

test("syosetu: a book that cannot be opened is an error", async (t) => {
  mockSite(t, {});
  await assert.rejects(tocSyosetu("https://ncode.syosetu.com/n0000aa/"));
});
