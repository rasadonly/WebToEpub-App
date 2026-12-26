import test from "node:test";
import assert from "node:assert/strict";
import { bodyHako, tocHako } from "../../src/parsers/hako.js";
import { mockSite, prose, textOf } from "./_harness.js";

const BOOK = "https://ln.hako.vn/truyen/1-demo";

test("hako: lists the chapters in page order without other links", async (t) => {
  mockSite(t, {
    [BOOK]: `<a href="/truyen/2-other">Other</a><ul class="list-chapters"><li><div class="chapter-name"><a href="/truyen/1-demo/c10-mot"> Một </a></div></li>
      <li><div class="chapter-name"><a href="/truyen/1-demo/c11-hai">Hai</a></div></li></ul>`,
  });
  assert.deepEqual(await tocHako(BOOK), [
    { url: `${BOOK}/c10-mot`, title: "Một" },
    { url: `${BOOK}/c11-hai`, title: "Hai" },
  ]);
});

test("hako: reads an unprotected chapter without the page around it", async (t) => {
  mockSite(t, { [`${BOOK}/c10-mot`]: `<nav>Site menu</nav><div id="chapter-content">${prose("Plain")}</div>` });
  assert.match(textOf(await bodyHako(`${BOOK}/c10-mot`)), /^Plain line 1 .*Plain line 12 .*testing\.$/);
});

test("hako: decodes protected chapters, whose pieces arrive shuffled", async (t) => {
  const key = "k3y";
  const xor = (text) => Buffer.from(Buffer.from(text).map((byte, i) => byte ^ key.charCodeAt(i % key.length))).toString("base64");
  const page = (scheme, pieces) =>
    `<div id="chapter-c-protected" data-s="${scheme}" data-k="${key}" data-c="${JSON.stringify(pieces).replace(/"/g, "&quot;")}"></div>`;
  const reversed = Buffer.from(prose("Đảo")).toString("base64").split("").reverse().join("");
  mockSite(t, {
    [`${BOOK}/xor`]: page("xor_shuffle", [`0002${xor(prose("Sau"))}`, `0001${xor(prose("Trước"))}`]),
    [`${BOOK}/reverse`]: page("base64_reverse", [
      `0002${Buffer.from(reversed.slice(300)).toString("base64")}`, `0001${Buffer.from(reversed.slice(0, 300)).toString("base64")}`,
    ]),
  });
  assert.equal(textOf(await bodyHako(`${BOOK}/xor`)), textOf(prose("Trước") + prose("Sau")));
  assert.equal(textOf(await bodyHako(`${BOOK}/reverse`)), textOf(prose("Đảo")));
});

test("hako: decodes a very short protected chapter, but not data it cannot read", async (t) => {
  const page = (bytes) =>
    `<div id="chapter-content">Đang tải<div id="chapter-c-protected" data-s="none" data-k="" data-c="[&quot;0001${Buffer.from(bytes).toString("base64")}&quot;]"></div></div>`;
  mockSite(t, { [`${BOOK}/short`]: page("<p>Hết truyện.</p>"), [`${BOOK}/broken`]: page([0xff, 0xfe, 0xfd]) });
  assert.equal(textOf(await bodyHako(`${BOOK}/short`)), "Hết truyện.");
  assert.equal(textOf(await bodyHako(`${BOOK}/broken`)), "Đang tải");
});
