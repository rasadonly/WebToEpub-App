import { test } from 'node:test';
import assert from 'node:assert/strict';
import { directUrl, isChapterResult, rankNovels, resultKey, scoreNovel } from './novelSearch.ts';

const book = (title, url = 'https://books.example.com/b/1', author = '') => ({ title, url, author, source: 'x' });
const titles = (query, ...list) => rankNovels(list.map((t, i) => book(t, `https://books.example.com/b/${i}`)), query).results.map(r => r.title);

test('unrelated results are left out and the best match comes first', () => {
  assert.deepEqual(
    titles('iron lantern', 'Free', 'Lantern Street', 'The Iron Lantern Keeper of the North', 'Iron Lantern 2', 'Iron Lantern', 'A Lantern Made of Iron'),
    ['Iron Lantern', 'Iron Lantern 2', 'The Iron Lantern Keeper of the North', 'A Lantern Made of Iron'],
  );
});

test('small words do not make a match', () => {
  assert.deepEqual(titles('the king of the river', 'The Cook of the Hill', 'King of the River'), ['King of the River']);
});

test('a typing slip, missing accents, joined words and unfinished words still match', () => {
  for (const query of ['solo leveilng', 'solo levling', 'sololeveling', 'solo lev', 'Sölo Leveling!']) {
    assert.deepEqual(titles(query, 'Solo Leveling', 'Solo Farming'), ['Solo Leveling'], query);
  }
  assert.equal(scoreNovel(book('Slope Leveling'), 'solo leveling') >= 2, false);
});

test('titles without spaces match by their letters', () => {
  assert.deepEqual(titles('重生', '重生之都市', '都市生活', '剑来'), ['重生之都市']);
  assert.deepEqual(titles('異世界', '異世界の本屋', '学園の本屋'), ['異世界の本屋']);
  assert.deepEqual(titles('kiếm lai', 'Kiếm Lai', 'Đại Đạo'), ['Kiếm Lai']);
});

test('a translated title matches by its address, and an author by name', () => {
  assert.ok(scoreNovel(book('Хранитель фонаря', 'https://r.example.com/ranobe/12-lantern-keeper.html'), 'lantern keeper') >= 2);
  assert.ok(scoreNovel(book('Quiet Days', undefined, 'Demo Writer'), 'demo writer') >= 2);
});

test('near misses appear only when nothing fits', () => {
  const near = rankNovels([book('Iron Street'), book('Lamp')], 'iron lantern');
  assert.equal(near.closest, true);
  assert.deepEqual(near.results.map(r => r.title), ['Iron Street']);
  assert.deepEqual(rankNovels([book('Iron Street')], 'zzzz qqqq'), { results: [], closest: false });
  assert.deepEqual(rankNovels([book('Iron Street')], '!!!'), { results: [], closest: false });
});

test('one book page has one key', () => {
  const key = resultKey('https://www.books.example.com/novel/demo/');
  for (const url of ['http://books.example.com/novel/demo', 'https://m.books.example.com/novel/demo/']) assert.equal(resultKey(url), key);
  assert.notEqual(resultKey('https://books.example.com/view?sid=1'), resultKey('https://books.example.com/view?sid=2'));
});

test('single chapters are told apart from books', () => {
  const chapter = (title, path = '/demo') => isChapterResult({ title, url: `https://blog.example.com${path}` });
  for (const t of ['IL CH118: A Visit', 'Chapter 9 – Rivals', 'IL: Volume 3 Chapter 44', 'IL2: V9C4', 'IL Ch 106 – A Trip']) assert.equal(chapter(t), true, t);
  for (const t of ['Iron Lantern', 'The Last Chapter', 'Iron Lantern Chapter 1-200', 'V12 Engine', 'Episode Zero']) assert.equal(chapter(t), false, t);
  assert.equal(chapter('Demo', '/2022/07/26/demo/'), true);
  assert.equal(chapter('Demo', '/read/demo/chapter-1'), true);
  assert.equal(chapter('Demo', '/read/demo'), false);
});

test('links through a proxy become the book\'s own address', () => {
  const page = 'https://books.example.com/iron-lantern.html?id=2&v=a%20b';
  const through = proxy => proxy + encodeURIComponent(page);
  for (const proxy of ['https://p.example.app/api/proxy?url=', 'https://p.example.net/?url=', 'https://p.example.org/v1/proxy?quest=', 'https://p.example.win/raw?url=']) {
    assert.equal(directUrl(through(proxy)), page);
  }
  assert.equal(directUrl('https://a.example.app/api/proxy?url=' + encodeURIComponent(through('https://b.example.net/?url='))), page);
  assert.equal(directUrl(page), page);
  assert.equal(directUrl('https://books.example.com/go?url=https://other.example.com'), 'https://books.example.com/go?url=https://other.example.com');
  assert.equal(directUrl('not a link'), 'not a link');
});
