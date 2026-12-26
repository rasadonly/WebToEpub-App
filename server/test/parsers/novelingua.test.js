import test from "node:test";
import assert from "node:assert/strict";
import { tocNovelingua } from "../../src/parsers/novelingua.js";
import { mockSite } from "./_harness.js";

const SITE = "https://novelingua.com";
const link = (n) => `<a href="${SITE}/demo-chapter-${n}/">Part ${n}</a>`;
const chapters = (...ns) => ns.map((n) => ({ url: `${SITE}/demo-chapter-${n}/`, title: `Part ${n}` }));

test("novelingua: adds the newest chapters from the sibling page", async (t) => {
  mockSite(t, {
    [`${SITE}/demo/`]: `${link(2)}${link(1)}<a href="${SITE}/contact/">Contact</a><a href="${SITE}/demo-front/">Next Chapters</a>`,
    [`${SITE}/demo-front/`]: link(10) + link(3) + link(2),
  });
  assert.deepEqual(await tocNovelingua(`${SITE}/demo/`), chapters(1, 2, 3, 10));
});

test("novelingua: a series without a sibling page needs one request", async (t) => {
  const requests = mockSite(t, { [`${SITE}/demo/`]: link(2) + link(1) });
  assert.deepEqual(await tocNovelingua(`${SITE}/demo/`), chapters(1, 2));
  assert.equal(requests.length, 1);
});

test("novelingua: a failed sibling page is an error, but a dead link to one is not", async (t) => {
  const page = `${link(1)}<a href="${SITE}/demo-front/">Next Chapters</a>`;
  mockSite(t, { [`${SITE}/demo/`]: page });
  assert.deepEqual(await tocNovelingua(`${SITE}/demo/`), chapters(1));
  t.mock.restoreAll();
  mockSite(t, { [`${SITE}/demo/`]: page, [`${SITE}/demo-front/`]: () => new Response("down", { status: 500 }) });
  await assert.rejects(tocNovelingua(`${SITE}/demo/`), /Incomplete chapter list/);
});
