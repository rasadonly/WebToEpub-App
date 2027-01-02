"use strict";

parserFactory.register("skydemonorder.com", () => new SkydemonorderParser());

class SkydemonorderParser extends Parser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        // Qi-unlock / Premium / Lifetime Unlock / Reading Pass episodes
        // are paid (Step 4B): drop them from the TOC, only free
        // episodes ship. The marker check reads the row around the
        // link minus the episode title, so a title containing the word
        // "Premium" is not dropped by itself.
        return [...dom.querySelectorAll("div[x-show='expanded'] a")]
            .filter(a => !SkydemonorderParser.isLockedRow(a))
            .map(a => this.hyperLinkToChapter(a))
            .reverse();
    }

    static isLockedRow(link) {
        let row = link;
        let marker = `${link.getAttribute?.("class") || ""}`;
        const title = link.querySelector("span")?.textContent?.trim() || "";
        for (let i = 0; i < 4 && row.parentElement; i++) {
            row = row.parentElement;
            // Stop at the list container: a neighbour's premium badge
            // must not mark every episode locked.
            if (row.querySelectorAll("a[href]").length > 1) break;
            marker += ` ${row.getAttribute?.("class") || ""} ${(row.textContent || "").replace(title, " ")}`;
        }
        return /unlock this chapter|for \d+ qi|\bqi\b[^.]{0,20}unlock|premium|lifetime unlock|reading pass|🔒/i.test(marker);
    }

    hyperLinkToChapter(link) {
        let episode = link.parentElement.parentElement
            .querySelector("[x-text='chapter.episode']")
            ?.textContent;
        let titleText = link.querySelector("span")?.textContent?.trim() || link.textContent.trim();

        return {
            sourceUrl: link.href,
            title: `Episode ${episode}: ${titleText}`,
        };
    }

    findContent(dom) {
        let content = dom.querySelector("[wire\\:ignore]");
        // Direct premium chapter URL: an unlock prompt with no real
        // prose is a locked chapter, not a short one. (Free chapters
        // can carry an unlock prompt for the NEXT episode after full
        // text, so only a thin/absent body counts as locked.)
        let text = (content?.textContent || "").trim();
        let pageText = dom.body?.textContent || "";
        if (text.length < 500 &&
            /unlock this chapter|for \d+ qi|lifetime unlock|reading pass/i.test(pageText)) {
            throw new Error("Skydemonorder chapter is qi-locked/premium — only free chapters can be converted");
        }
        return content;
    }

    extractTitleImpl(dom) {
        return dom.querySelector("h1");
    }

    findChapterTitle(dom) {
        let h1 = dom.querySelector("h1");
        return h1.textContent.trim() + ": " + h1.nextElementSibling.textContent;
    }

    findCoverImageUrl(dom) {
        return util.getFirstImgSrc(dom, "div.w-full");
    }

    getInformationEpubItemChildNodes(dom) {
        return [...dom.querySelectorAll(".lg\\:col-span-2 .text-primary-500")];
    }
}
