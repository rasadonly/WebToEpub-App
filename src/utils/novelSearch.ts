// What makes a search result worth showing: used by the live novel search.
import { normalizeBookSearch } from './librarySearch.ts';

export interface NovelResult {
  title: string;
  url: string;
  source: string;
  snippet?: string;
  author?: string;
}

const STOP_WORDS = new Set(['a', 'an', 'and', 'the', 'of', 'in', 'on', 'to', 'for', 'at', 'by', 'is', 'my', 'i']);
// Scripts written without spaces: words cannot be split, so compare letters.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

const compact = (value: string) => normalizeBookSearch(value).replace(/\s/g, '');

/** The words of a query that carry meaning ("lord of the mysteries" → lord, mysteries). */
function queryWords(query: string): string[] {
  const words = [...new Set(normalizeBookSearch(query).split(' ').filter(Boolean))];
  const strong = words.filter(w => !STOP_WORDS.has(w));
  return strong.length ? strong : words;
}

/** True when two words differ by one typed letter (added, missing, wrong or swapped). */
function oneTypoApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const restA = a.slice(i);
  const restB = b.slice(i);
  return restA.slice(1) === restB.slice(1)
    || restA === restB.slice(1)
    || restA.slice(1) === restB
    || (restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2));
}

function wordFound(word: string, words: string[], joined: string): boolean {
  if (UNSPACED.test(word)) return joined.includes(word);
  return words.some(w => w === word
    || (word.length >= 3 && w.startsWith(word))
    || (word.length >= 5 && oneTypoApart(word, w)));
}

/** The part of an address that names the book. */
function slugOf(url: string): string {
  try {
    const { pathname } = new URL(url);
    return decodeURIComponent(pathname).replace(/\.html?$/i, '');
  } catch {
    return '';
  }
}

/** How well a result fits: 0 = unrelated, 1 = some of the words, 2 and more = a match. */
export function scoreNovel(result: NovelResult, query: string): number {
  const wanted = normalizeBookSearch(query);
  const words = queryWords(query);
  const title = normalizeBookSearch(result.title);
  if (!words.length || !title) return 0;
  if (title === wanted) return 100;

  const titleWords = title.split(' ');
  const extra = Math.min(9, Math.max(0, titleWords.length - wanted.split(' ').length));
  const tight = 9 - extra;
  if (title.startsWith(`${wanted} `)) return 80 + tight;
  const joined = compact(result.title);
  const wantedJoined = compact(query);
  if (` ${title} `.includes(` ${wanted} `)) return 60 + tight;
  if (wantedJoined.length >= (UNSPACED.test(wantedJoined) ? 2 : 5) && joined.includes(wantedJoined)) return 50 + tight;

  const inTitle = words.filter(w => wordFound(w, titleWords, joined)).length;
  if (inTitle === words.length) return 30 + tight;

  // Translated titles often keep the English name in the address, and people
  // search by author too.
  const other = normalizeBookSearch(`${result.title} ${result.author || ''} ${slugOf(result.url)}`);
  const found = words.filter(w => wordFound(w, other.split(' '), other.replace(/\s/g, ''))).length;
  const needed = words.length <= 2 ? words.length : Math.ceil(words.length * 0.6);
  if (found >= needed) return 10 + (found / words.length) * 10 + tight / 10;
  return found / words.length >= 0.5 ? found / words.length : 0;
}

/** Best first, unrelated results left out. When nothing fits, `closest`
 *  results sharing at least half the words are returned instead. */
export function rankNovels<T extends NovelResult>(list: T[], query: string): { results: T[]; closest: boolean } {
  const scored = list.map(r => ({ r, s: scoreNovel(r, query) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s);
  const fits = scored.filter(x => x.s >= 2);
  return { results: (fits.length ? fits : scored).map(x => x.r), closest: !fits.length && scored.length > 0 };
}

/** The book's own address when a source hands back a link through a proxy. */
export function directUrl(url: string): string {
  let link = url;
  // A proxied page can itself have been read through a proxy.
  for (let i = 0; i < 3; i++) {
    try {
      const u = new URL(link);
      const target = u.searchParams.get('url') || u.searchParams.get('quest');
      const proxied = /(^|\/)(proxy|raw)$/.test(u.pathname) || (u.pathname === '/' && [...u.searchParams.keys()].length === 1);
      if (!target || !proxied || !/^https?:\/\//i.test(target)) break;
      link = target;
    } catch {
      break;
    }
  }
  return link;
}

/** One key per book page, however its address is written. */
export function resultKey(url: string): string {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^(www|m)\./, '') + decodeURIComponent(u.pathname).replace(/\/+$/, '') + u.search;
  } catch {
    return url;
  }
}

const CHAPTER_PATHS = [
  /\/chapter-?\d+/, /-chapter-\d+(\/|$)/, /\/ch-?\d+(\/|$)/, /-ch-?\d+(\/|$)/, /\/c\d+(\/|$)/,
  /\/v\d+c\d+(\/|$)/, /-v\d+c\d+(\/|$)/, /\/episode-?\d+(\/|$)/,
  // Dated WordPress posts are chapters; book pages are not dated.
  /\/\d{4}\/\d{2}\/\d{2}\//,
  // /read/<slug> is a book page on NovelNice; a further segment is a chapter.
  /\/read\/[^/]+\/.+/, /\/read\/(chapter|ch)-?\d+/,
];
const CHAPTER_TITLE = /\b(?:chapter|chap|ch|episode|ep)\.?\s*\d+(?![\d.]*\s*(?:-|–|—|to|~)\s*\d)|\bv(?:ol)?\.?\s*\d+\s*c(?:h)?\.?\s*\d+/i;

/** True for a single chapter: blog searches return posts, not books. */
export function isChapterResult({ url, title }: { url: string; title: string }): boolean {
  if (CHAPTER_TITLE.test(title)) return true;
  try {
    const path = new URL(url).pathname.toLowerCase();
    return CHAPTER_PATHS.some(p => p.test(path));
  } catch {
    return true;
  }
}
