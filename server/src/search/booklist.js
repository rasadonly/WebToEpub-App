// Search in the saved book lists of small translation sites (bookList.json,
// written by scripts/build-book-list.mjs). Asking 165 sites on every search
// would be slow and unkind to them; their lists change rarely.
import { readFileSync } from "node:fs";
import { plain } from "./_shared.js";

const SMALL_WORDS = new Set(["a", "an", "and", "the", "of", "in", "on", "to", "for", "at", "by", "is", "my", "i"]);
const MOST = 30; // the page ranks them; ten would hide a site behind others

/** { "host": [["Title", "/address", chapters], …] } → one flat, searchable list. */
export function readBookList(sites) {
  return Object.entries(sites).flatMap(([site, books]) => books.map(([title, path, chapters]) => {
    const url = path.startsWith("/") ? `https://${site}${path}` : path;
    let slug = path;
    try { slug = decodeURIComponent(path); } catch { /* keep it as written */ }
    return { title, url, chapters: chapters || 0, site: site.replace(/^www\./, ""), name: ` ${plain(title)} `, hay: ` ${plain(title)} ${plain(slug)} ` };
  }));
}

/** Books that have the words of the query in their title or address, best first. */
export function findBooks(books, query, limit) {
  const wanted = plain(query);
  const all = [...new Set(wanted.split(" ").filter(Boolean))];
  const strong = all.filter((w) => !SMALL_WORDS.has(w));
  const words = strong.length ? strong : all;
  if (!words.length) return [];
  // A short word must start a word, or "art" would find "heart". Scripts
  // written without spaces have no word starts.
  const has = (text, w) => (/^[\p{Script=Latin}\d]+$/u.test(w) ? text.includes(` ${w}`) : text.includes(w));
  const need = words.length < 3 ? words.length : Math.ceil(words.length * 0.6);
  const found = [];
  for (const book of books) {
    const hits = words.filter((w) => has(book.hay, w)).length;
    if (hits < need) continue;
    const exact = book.name.trim() === wanted ? 4 : book.name.includes(` ${wanted} `) ? 2 : 0;
    found.push({ book, score: hits / words.length + exact, length: book.name.length });
  }
  found.sort((a, b) => b.score - a.score || a.length - b.length);
  return found.slice(0, limit).map(({ book: { title, url, chapters, site } }) => ({ title, url, chapters, site, author: "", language: "", source: "" }));
}

let books = null;

export async function searchBookList(query, limit = 10) {
  books ??= readBookList(JSON.parse(readFileSync(new URL("./bookList.json", import.meta.url), "utf8")).sites);
  return findBooks(books, query, Math.max(limit, MOST));
}
