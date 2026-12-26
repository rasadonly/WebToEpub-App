import test from "node:test";
import assert from "node:assert/strict";
import { bodyPiaotia } from "../../src/parsers/piaotia.js";
import { mockSite, prose, textOf } from "./_harness.js";

const CHAPTER = "https://www.piaotia.com/html/1/2/3.html";

test("piaotia: cuts the chapter out from between the top and bottom links", async (t) => {
  mockSite(t, { [CHAPTER]: `<body><div class="toplink"><a href="/">Site menu</a></div><table><tr><td>Tools</td></tr></table><center>Buy now</center>${prose("Story")}<div class="bottomlink"><a href="4.html">Next page</a></div><p>Copyright</p></body>` });
  const text = textOf(await bodyPiaotia(CHAPTER));
  assert.match(text, /^Story line 1 .*Story line 12 .*testing\.$/);
  assert.doesNotMatch(text, /Site menu|Tools|Buy now|Next page|Copyright/);
});

test("piaotia: a page without those markers still gives its text", async (t) => {
  mockSite(t, { [CHAPTER]: `<html><body><div>${prose("Plain")}</div></body></html>` });
  assert.match(textOf(await bodyPiaotia(CHAPTER)), /Plain line 1 .*Plain line 12 /);
});
