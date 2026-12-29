import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dedupeLibraryBooks, chaptersFromLibraryPath } from './libraryDedupe.ts';

const book = (id, title, size, date, chapters) => ({
  id, title, size, uploadedAt: `${date}T00:00:00Z`, ...(chapters ? { chapters } : {}),
});

test('newer small copy never hides the older biggest copy', () => {
  // Shadow Slave, 29 Dec 2026: a fresh 95-chapter copy (390 KB) was
  // displayed over the complete 14.9 MB copy under newest-first dedupe.
  const out = dedupeLibraryBooks([
    book('a', 'Shadow Slave', 390_514, '2026-12-29'),
    book('b', 'Shadow Slave', 14_935_230, '2026-12-06'),
    book('c', 'Shadow Slave', 11_870_000, '2026-12-29'),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'b');
});

test('same date: biggest copy wins', () => {
  const out = dedupeLibraryBooks([
    book('a', 'Book', 500_000, '2026-12-29'),
    book('b', 'Book', 9_000_000, '2026-12-29'),
  ]);
  assert.equal(out[0].id, 'b');
});

test('known chapter counts beat bytes; unknown counts fall back to size', () => {
  const known = dedupeLibraryBooks([
    book('a', 'Book', 20_000_000, '2026-12-01', 500),
    book('b', 'Book', 8_000_000, '2026-12-29', 3282),
  ]);
  assert.equal(known[0].id, 'b');
  const mixed = dedupeLibraryBooks([
    book('a', 'Book', 20_000_000, '2026-12-01'),
    book('b', 'Book', 8_000_000, '2026-12-29', 3282),
  ]);
  assert.equal(mixed[0].id, 'a');
});

test('equal size: newest wins; winners list newest-first; CJK titles kept', () => {
  const out = dedupeLibraryBooks([
    book('a', 'Book', 1_000_000, '2026-12-01'),
    book('b', 'Book', 1_000_000, '2026-12-29'),
    book('c', 'Other', 500_000, '2026-12-15'),
    book('d', '科举', 600_000, '2026-12-20'),
    book('e', '武圣', 700_000, '2026-12-10'),
  ]);
  assert.deepEqual(out.map((x) => x.id), ['b', 'd', 'c', 'e']);
});

test('chapter marker parsed from library path; old paths have none', () => {
  assert.equal(chaptersFromLibraryPath('books/2026-12-29/shadow-slave-ch3282-i4rli0.epub'), 3282);
  assert.equal(chaptersFromLibraryPath('books/2026-12-06/shadow-slave-abc123.epub'), undefined);
  // A title ending in -ch12 without the random suffix is not a marker.
  assert.equal(chaptersFromLibraryPath('books/2026-12-29/my-ch12.epub'), undefined);
});
