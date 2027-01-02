import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkParagraphs } from './ttsBReader.ts';

test('chunks respect max chars and paragraph mapping', () => {
  const paras = [
    { text: 'One short sentence. Another one here!' },
    { text: Array(30).fill('This is a fairly long sentence about the young master.').join(' ') },
    { text: 'Final paragraph.' },
  ];
  const chunks = chunkParagraphs(paras, 0, 380);
  assert.ok(chunks.length > 3);
  for (const c of chunks) assert.ok(c.text.length <= 380, c.text.length);
  assert.equal(chunks[0].paraIndex, 0);
  assert.equal(chunks[chunks.length - 1].paraIndex, 2);
  assert.ok(chunks.some((c) => c.paraIndex === 1));
});

test('startPara skips earlier paragraphs; long sentence hard-splits', () => {
  const paras = [{ text: 'skip me.' }, { text: 'word '.repeat(300).trim() }];
  const chunks = chunkParagraphs(paras, 1, 380);
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every((c) => c.paraIndex === 1 && c.text.length <= 380));
});

test('empty paragraphs produce no chunks', () => {
  assert.deepEqual(chunkParagraphs([{ text: '  ' }, { text: '' }]), []);
});
