import test from "node:test";
import assert from "node:assert/strict";
import { tocJjwxc } from "../../src/parsers/jjwxc.js";
import { mockSite } from "./_harness.js";

const BOOK = "https://www.jjwxc.net/onebook.php?novelid=55";

test("jjwxc: decodes the Chinese page and lists each chapter once", async (t) => {
  // "第一章" and "第二章" as the site sends them, in GB2312 bytes.
  const one = "\xb5\xda\xd2\xbb\xd5\xc2", two = "\xb5\xda\xb6\xfe\xd5\xc2";
  const html = `<a href="onebook.php?novelid=55&amp;chapterid=1">${one}</a><a href="/onebook.php?novelid=55&amp;chapterid=2">${two}</a>
    <a href="onebook.php?novelid=55&amp;chapterid=1">${two}</a><a href="onebook.php?novelid=55&amp;chapterid=3"></a>
    <a href="/report.php?novelid=55&amp;chapterid=1">Report</a><a href="onebook.php?novelid=66">Other book</a>`;
  mockSite(t, { [BOOK]: new Response(Buffer.from(html, "latin1"), { headers: { "content-type": "text/html; charset=gb2312" } }) });
  assert.deepEqual(await tocJjwxc("http://www.jjwxc.net/onebook.php?novelid=55&chapterid=2"), [
    { url: `${BOOK}&chapterid=1`, title: "第一章" },
    { url: `${BOOK}&chapterid=2`, title: "第二章" },
  ]);
});

test("jjwxc: an address without a book returns no chapters", async (t) => {
  const requests = mockSite(t, {});
  assert.deepEqual(await tocJjwxc("https://www.jjwxc.net/"), []);
  assert.equal(requests.length, 0);
});
