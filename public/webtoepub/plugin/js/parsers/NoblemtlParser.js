"use strict";

//dead url
parserFactory.register("bookalb.com", () => new NoblemtlParser());
parserFactory.register("ckandawrites.online", () => new KnoxtspaceParser());
parserFactory.register("daotranslate.us", () => new NoblemtlParser());
//dead url
//dead url
parserFactory.register("hoxionia.com", () => new NoblemtlParser());
parserFactory.register("jobnib.com", () => new NoblemtlParser());
parserFactory.register("moonlightnovel.com", () => new NoblemtlParser());
parserFactory.register("novelcranel.org", () => new NoblemtlParser());
//dead url
//dead url
//dead url
parserFactory.register("tamagotl.com", () => new NoblemtlParser());
parserFactory.register("taonovel.com", () => new NoblemtlParser());
parserFactory.register("lazygirltranslations.com", () => new LazygirltranslationsParser());
//dead url

parserFactory.register("pandamtl.com", () => new NoblemtlParser());
parserFactory.register("universalnovel.com", () => new NoblemtlParser());


parserFactory.registerRule(
    (url, dom) => NoblemtlParser.isNoblemtlTheme(dom) * 0.7,
    () => new NoblemtlParser()
);

class NoblemtlParser extends Parser {
    constructor() {
        super();
    }

    static isNoblemtlTheme(dom) {
        return (dom.querySelector("div.eplister a") != null) &&
            (dom.querySelector(".thumbook, .sertothumb") != null);
    }

    // Jobnib coin-locks chapters and splits them into locked parts
    // ("🔒 Tap to start reading in Jobnib / Read Part 1 to unlock",
    // Step 4B). Drop locked rows; only fully-free chapters ship.
    // Markers are specific enough to apply on every Noblemtl host.
    static isLockedRow(link) {
        // Parent text only when the parent wraps just this row — the
        // eplister container's text would lock every chapter.
        let parent = link.parentElement;
        let rowText = `${link.textContent || ""} ${parent && parent.querySelectorAll("a[href]").length <= 1 ? parent.textContent || "" : ""} ${link.getAttribute?.("class") || ""} ${parent?.getAttribute?.("class") || ""}`;
        return /🔒|tap to start reading in jobnib|read part \d+ to unlock|unlock (this|with|for) (chapter|coins?)|\bcoins? to unlock\b/i.test(rowText);
    }

    static freeChapterLinks(dom) {
        return [...dom.querySelectorAll("div.eplister a")]
            .filter(a => !NoblemtlParser.isLockedRow(a));
    }

    async getChapterUrls(dom) {
        let chapters = NoblemtlParser.freeChapterLinks(dom)
            .map(this.linkToChapter)
            .reverse();
        if (0 < chapters.length) {
            return chapters;
        }
        // universalnovel.com only (backend tocUniversalNovel): a chapter-URL
        // input (/{slug}-chapter-N/) has no eplister; normalize to
        // /series/{slug}/ and read the eplister there.
        let url = null;
        try {
            url = new URL(dom.baseURI);
        } catch (e) { /* fall through */ }
        if (url && url.hostname === "universalnovel.com") {
            let slug = url.pathname.match(/^\/series\/([a-z0-9-]+)\/?$/i)?.[1]
                || url.pathname.match(/^\/([a-z0-9-]+?)-chapter-\d+(?:-\d+)?\/?$/i)?.[1];
            if (slug) {
                try {
                    let seriesDom = (await HttpClient.wrapFetch(`${url.origin}/series/${slug}/`)).responseXML;
                    return NoblemtlParser.freeChapterLinks(seriesDom)
                        .map(this.linkToChapter)
                        .reverse();
                } catch (e) { /* fall through to empty list */ }
            }
        }
        return chapters;
    }

    linkToChapter(link) {
        let titleName = link.querySelector(".epl-title")?.textContent?.trim() ?? "";
        let title = NoblemtlParser.extractChapterNum(link).trim() + " "
            + titleName;
        return ({
            sourceUrl:  link.href,
            title: title
        });
    }

    static extractChapterNum(link) {
        let eplnum = link.querySelector(".epl-num");
        let chapnum = eplnum.querySelector(".chapter_num");
        return chapnum == null
            ? eplnum.textContent
            : chapnum.textContent;
    }

    findContent(dom) {
        let content = dom.querySelector(".entry-content");
        // A locked part-half carries the unlock prompt in its body;
        // shipping the free half as a whole chapter is wrong, so a
        // direct locked-part URL fails honest instead.
        if (/🔒|tap to start reading in jobnib|read part \d+ to unlock/i.test(content?.textContent || "")) {
            throw new Error("Jobnib chapter part is coin-locked — only fully free chapters can be converted");
        }
        return content;
    }

    extractTitleImpl(dom) {
        return dom.querySelector("h1.entry-title");
    }

    removeUnwantedElementsFromContentElement(element) {
        let toRemove = [...element.querySelectorAll("p")]
            .filter(p => p.style.opacity === "0");
        util.removeElements(toRemove);
        util.removeElements(this.findEmptySpanElements(element));
        util.removeChildElementsMatchingSelector(element, "span.modern-footnotes-footnote__note");
        util.removeChildElementsMatchingSelector(element, "span.footnote_tooltip");
        util.removeChildElementsMatchingSelector(element, "div#hpk");
        super.removeUnwantedElementsFromContentElement(element);
    }

    findEmptySpanElements(element) {
        return [...element.querySelectorAll("span")]
            .filter(s => !s.firstChild);
    }

    findChapterTitle(dom, webPage) {
        return webPage.title;
    }

    static buildChapterTitle(dom) {
        let title = "";
        let addText = (selector) => {
            let element = dom.querySelector(selector);
            if (element != null) {
                title += " " +  element.textContent;
            }
        };
        addText("h1.entry-title");
        addText(".cat-series");
        return title;
    }

    findCoverImageUrl(dom) {
        return util.getFirstImgSrc(dom, ".thumbook, .sertothumb");
    }

    preprocessRawDom(webPageDom) {
        util.removeChildElementsMatchingSelector(webPageDom, "div.saboxplugin-wrap, div.code-block");
    }

    getInformationEpubItemChildNodes(dom) {
        let info = dom.querySelector("div.synp .entry-content, div.sersys.entry-content");
        return info == null
            ? []
            : [info];
    }
}

class KnoxtspaceParser extends NoblemtlParser {
    constructor() {
        super();
    }

    findChapterTitle(dom) {
        return NoblemtlParser.buildChapterTitle(dom);
    }

    stripAdverts(node) {
        // On Knoxt chapters, first code-block contains chapter text and advert
        for (let block of node.querySelectorAll("div.code-block")) {
            util.removeChildElementsMatchingSelector(
                block,
                "center, div.ad-container"
            );
            util.flattenNode(block);
        }
    }

    preprocessRawDom(webPageDom) {
        this.stripAdverts(webPageDom);
        super.preprocessRawDom(webPageDom);
    }

    cleanInformationNode(node) {
        this.stripAdverts(node);
    }
}

class WhitemoonlightnovelsParser extends NoblemtlParser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        return NoblemtlParser.freeChapterLinks(dom)
            .map(this.linkToChapter);
    }

    findChapterTitle(dom) {
        return NoblemtlParser.buildChapterTitle(dom);
    }

    cleanInformationNode(node) {
        util.removeChildElementsMatchingSelector(node, ".code-block");
    }
}

class LazygirltranslationsParser extends KnoxtspaceParser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        if (dom.querySelector("div.eplister a"))
        {
            return super.getChapterUrls(dom);
        }
        let menu = dom.querySelector(".page");
        return util.hyperlinksToChapterList(menu);        
    }
}

class MyNovelOnlineParser extends NoblemtlParser {
    constructor() {
        super();
        this.minimumThrottle = 3000;
    }

    findChapterTitle(dom) {
        return dom.querySelector(".epheader .entry-title");
    }

    findContent(dom) {
        let content = dom.querySelector(".epwrapper .epcontent");
        //there are random links embeded everywhere i think it is to boost other sites on google as the other site is "relevant"
        for (let e of content.querySelectorAll("p.chapter a.num-link")) {
            let pnode = dom.createElement("span");
            pnode.textContent = e.innerText;
            e.replaceWith(pnode);
        }
        return content;
    }

    removeUnwantedElementsFromContentElement(content) {
        util.removeElements(content.querySelectorAll("div.post-views, div.chapter-protected-message"));
        super.removeUnwantedElementsFromContentElement(content);
    }
}

class NovelsknightlParser extends NoblemtlParser {
    constructor() {
        super();
        this.minimumThrottle = 3000;
    }

    findContent(dom) {
        return dom.querySelector("[itemprop='text']");
    }
}

class CyborgTlParser extends NoblemtlParser {
    constructor() {
        super();
    }

    customRawDomToContentStep(chapter) {
        let crypt = chapter.rawDom.querySelector("#js-post-content");
        if (crypt) {
            crypt.textContent = crypt.getAttribute("data-obf");
        }
    }
}
