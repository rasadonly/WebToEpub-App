"use strict";

parserFactory.register("neobook.org", () => new NeobookParser());

class NeobookParser extends Parser { // eslint-disable-line no-unused-vars
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        // Backend tocNeobook: book/reader pages embed a `var data` state
        // object; build /reader/?book=&chapter={token} URLs from its
        // chapters[] sorted by `sort`. Fall back to the legacy list.
        try {
            let script = [...dom.querySelectorAll("script")]
                .filter(s => s.textContent.includes("var data = "))
                .map(s => s.textContent)[0];
            if (script) {
                let json = util.locateAndExtractJson(script, "var data = ");
                let chapters = json?.chapters;
                if (Array.isArray(chapters) && 0 < chapters.length) {
                    let book = null;
                    let origin = null;
                    try {
                        let u = new URL(dom.baseURI);
                        book = u.pathname.match(/\/book\/([^/]+)/)?.[1] || u.searchParams.get("book");
                        origin = u.origin;
                    } catch (e) { /* fall through */ }
                    if (book && origin) {
                        // Paid/closed chapters (NEO coins) never ship;
                        // a paid book's free intro chapters still do.
                        let free = chapters.filter(c => c?.token && !NeobookParser.isLockedChapter(c));
                        if (chapters.length && !free.length) {
                            throw new Error("Neobook book is paid/closed (NEO coins) — only free chapters can be converted");
                        }
                        return free.slice()
                            .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
                            .map(c => ({
                                sourceUrl: `${origin}/reader/?book=${book}&chapter=${c.token}`,
                                title: c.title || `Chapter ${c.sort}`
                            }));
                    }
                }
            }
        } catch (e) {
            if (/paid\/closed/.test(e?.message || "")) throw e; // honest locked, not legacy fallback
            /* fall through to legacy list */
        }
        let menu = dom.querySelector("div#book-about-chapters");
        return util.hyperlinksToChapterList(menu)
            .filter(c => !/🔒|\bpaid\b|\bclosed chapter\b/i.test(c.title || ""));
    }

    static isLockedChapter(c) {
        if (!c || typeof c !== "object") return true;
        let truthy = v => v === true || v === 1 || v === "1" || v === "true";
        if (Number(c.price) > 0 || Number(c.cost) > 0 || Number(c.neo_price) > 0) return true;
        if ([c.closed, c.locked, c.is_locked, c.paid, c.is_paid, c.premium, c.is_premium].some(truthy)) return true;
        if (c.free === false || c.is_free === false || c.open === false || c.is_open === false) return true;
        return /^(closed|paid|premium|locked|subscription)$/i.test(String(c.access || c.status || c.type || ""));
    }

    findContent(dom) {
        return Parser.findConstrutedContent(dom);
    }

    extractTitleImpl(dom) {
        return dom.querySelector("div.book-title");
    }

    findCoverImageUrl(dom) {
        return util.getFirstImgSrc(dom, "div.book-cover-wrapper");
    }

    async fetchChapter(url) {
        let rawHTML = (await HttpClient.fetchHtml(url)).responseXML;
        let json = this.extractJson(rawHTML);
        return this.buildChapter(json, url);
    }

    extractJson(rawHTML) {
        let prefix = "var data = ";
        let script = [...rawHTML.querySelectorAll("script")]
            .filter(s => s.textContent.includes(prefix))
            .map(s => s.textContent)[0];
        return util.locateAndExtractJson(script, prefix);
    }

    buildChapter(json, url) {
        // Backend bodyNeobook: select the chapter whose token matches the
        // URL param AND loaded === "1" (the old code took the first chapter
        // with any html, i.e. usually chapter 1 regardless of request).
        let token = null;
        try {
            token = new URL(url).searchParams.get("chapter");
        } catch (e) { /* fall through */ }
        let mine = json.chapters.filter(c => c?.token === token)[0];
        if (mine && NeobookParser.isLockedChapter(mine)) {
            throw new Error("Neobook chapter is paid/closed (NEO coins) — only free chapters can be converted");
        }
        // Never substitute a neighbouring chapter (the old fallback
        // shipped chapter 1 for any unloaded request).
        let chapter = (mine && String(mine.loaded) === "1" && (mine?.data?.html || mine?.html)) ? mine : null;
        if (!chapter) {
            throw new Error("Neobook chapter text is not available (paid/closed or not loaded)");
        }
        let newDoc = Parser.makeEmptyDocForContent(url);
        let title = newDoc.dom.createElement("h1");
        title.textContent = chapter.data?.title || chapter.title;
        newDoc.content.appendChild(title);
        let content = util.sanitize(chapter.data?.html || chapter.html);
        util.moveChildElements(content.body, newDoc.content);
        return newDoc.dom;
    }

    getInformationEpubItemChildNodes(dom) {
        return [...dom.querySelectorAll("#book-about-description")];
    }
}
