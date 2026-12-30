import test from "node:test";
import assert from "node:assert/strict";
import { fictionLiveBody, fictionLiveChapters } from "../../src/parsers/fictionlive.js";

const HOME = "https://fiction.live/stories/Some-Story/abc123/home";
const html = `<html><body>
  <article class="chapter"><div class="chapterContent"><p><strong>Chapter 1: The start.</strong></p><p>Invented opening line.</p></div></article>
  <article class="chapter choice is-far"><div class="chapterContent"><p>Poll option A</p></div></article>
  <article class="chapter readerPost is-far"><div class="chapterContent"><p>Reader post noise</p></div></article>
  <article class="chapter is-far"><div class="chapterContent"><p>Invented second segment.</p></div></article>
  <nav class="server-toc"><ol>
    <li><a href="/stories/Some-Story/abc123/2-Next/xyz789">2. Next</a></li>
    <li><a href="/stories/Some-Story/abc123/2-Next/xyz789">2. Next</a></li>
    <li><a href="/stories/Other-Story/zzz/1-Nope/qqq">Other book</a></li>
    <li><a href="/stories/Some-Story/abc123/reviews">Reviews</a></li>
  </ol></nav>
  <nav class="server-appendices"><ol>
    <li><a href="/stories/Some-Story/abc123/Character-Sheet/app1">Character Sheet</a></li>
  </ol></nav>
</body></html>`;

test("fictionlive: TOC is home chapter 1 + toc nav + appendices, deduped", () => {
  assert.deepEqual(fictionLiveChapters(html, HOME), [
    { url: HOME, title: "1. The start" },
    { url: "https://fiction.live/stories/Some-Story/abc123/2-Next/xyz789", title: "2. Next" },
    { url: "https://fiction.live/stories/Some-Story/abc123/Character-Sheet/app1", title: "Character Sheet" },
  ]);
});

test("fictionlive: body keeps plain segments, strips choice/readerPost", () => {
  const body = fictionLiveBody(html);
  assert.match(body, /Invented opening line/);
  assert.match(body, /Invented second segment/);
  assert.doesNotMatch(body, /Poll option|Reader post noise/);
});
