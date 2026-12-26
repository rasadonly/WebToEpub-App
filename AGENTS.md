# Project rules

- Serve completed EPUBs through `server/src/download.js` using Express file downloads; this provides standards-compliant Unicode filenames and handles missing files without crashing the server.
- Conversion jobs spool chapter XHTML to temporary files and stream EPUB output; shared fetch, packing, and upload pools prevent concurrent books from multiplying heap usage.
- NovGo metadata analysis and chapter loading share a short-lived, bounded server TOC result in the frontend; this avoids loading the browser parser and downloading the TOC twice while retaining its fallback.
- Library search uses browser-managed draft inputs synchronized through refs, separate from the submitted filter; typing must not redraw book lists. Keep download callbacks stable and expand book rows on demand, not with background timers.
- Render the Library overlay in a document-body portal and stop search submit propagation; its forms must never nest inside or submit the converter form.
- Use the shared Unicode-aware library search helpers for library filtering, suggestions, and query normalization; preserve non-Latin titles and reject empty or incidental one-letter fuzzy matches.
- Apply EPUB reader colors through one updatable chapter stylesheet sourced from global reader tokens; content hooks read the current theme from a ref so newly loaded chapters cannot restore stale colors, and embedded publisher colors cannot hide text.
- The default chapter list (`server/src/fetch/genericToc.js`) reads every list page or fails; the AI may only take out links that do not belong to the book, never interludes, epilogues or anything whose address names the book.
- The default parser uses no AI: chapter text comes from site selectors, then the densest text block, then main/article/body, so a chapter is never empty. AI is optional; the ai-parse NVIDIA fallback must use a model verified live (old Llama 3.x ids were retired).
- Both readers share `src/components/reader/` (window, settings, chapter list, read-aloud). `.reader-shell` maps the app's colour tokens to the reader theme, so use the normal token classes there, never fixed colours; chapter HTML goes through `chapterBlocks`, which must keep every line, repeated ones included.
- Blogs without a parser are read by `server/src/parsers/blogarchive.js`: a WordPress category/tag or a Blogger label comes whole from the blog's own feed, a contents page only from the links in its own text; an archive page must never fall back to its ten latest posts.
- Small translation sites are searched in one saved list, `server/src/search/bookList.json`, never site by site; refresh it with `node scripts/build-book-list.mjs` (sites in `bookListSites.json`), which keeps the old books of a site that does not answer.
