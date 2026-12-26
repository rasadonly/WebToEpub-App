import test from "node:test";
import assert from "node:assert/strict";
import { regexLinks } from "../../src/parsers/_shared.js";

test("shared link reader: titles are shown as readable text", () => {
  const titleOf = (inner) => regexLinks(`<a href="/c/1">${inner}</a>`, "https://site.test", /\/c\//)[0].title;
  assert.equal(titleOf("Don&#39;t &amp; Do"), "Don't & Do");
  assert.equal(titleOf("King&#8217;s&nbsp;<b>Road</b> &hellip;"), "King’s Road …");
  assert.equal(titleOf("R &amp; D"), "R & D");
  assert.equal(titleOf("1 &lt; 2 &amp;amp; 3"), "1 < 2 &amp; 3");
});
