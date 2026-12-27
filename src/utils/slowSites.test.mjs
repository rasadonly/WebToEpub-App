import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { partTitle, slowSiteEstimate, suggestedParts } from './slowSites.ts';

const NOVELI = 'https://noveli.to/novel/demo/one';

test('estimates only the slow sites', () => {
  assert.deepEqual(slowSiteEstimate(NOVELI, 1000), { host: 'noveli.to', time: '29 min' });
  assert.equal(slowSiteEstimate(NOVELI, 3480).time, '1 h 42 min');
  assert.equal(slowSiteEstimate('https://notnoveli.to/x', 1000), null);
  assert.equal(slowSiteEstimate('not a link', 1000), null);
});

test('parts cover every chapter exactly once', () => {
  assert.deepEqual(suggestedParts(NOVELI, 2410), [{ start: 1, end: 1000 }, { start: 1001, end: 2000 }, { start: 2001, end: 2410 }]);
  assert.deepEqual(suggestedParts(NOVELI, 1000), []);
  assert.deepEqual(suggestedParts('https://example.com/x', 9000), []);
});

test('parts have different titles', () => {
  assert.equal(partTitle('Demo', { start: 1, end: 1000 }), 'Demo (Chapters 1-1000)');
});

test('uses the same limits as the server', () => {
  const limits = file => [...readFileSync(new URL(file, import.meta.url), 'utf8')
    .matchAll(/host: ["']([^"']+)["'], max: (\d+), windowMs: ([\d_]+)/g)].map(m => m.slice(1));
  assert.ok(limits('./slowSites.ts').length);
  assert.deepEqual(limits('./slowSites.ts'), limits('../../server/src/fetch/paced.js'));
});
