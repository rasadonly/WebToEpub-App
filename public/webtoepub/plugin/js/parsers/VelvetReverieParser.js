"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for velvet-reverie.org: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("velvet-reverie.org", () => new VelvetReverieParser());

class VelvetReverieParser extends Parser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        let menu = dom.querySelector("div.story-toc ul");
        return util.hyperlinksToChapterList(menu);
    }

    findContent(dom) {
        let temp = dom.querySelector("div.mbs_posts_text");
        let toRemove = temp.querySelectorAll(".jum");
        for (let element of toRemove) {
            element.remove();
        }
        return temp;
    }

    extractTitleImpl(dom) {
        return dom.querySelector("div.story-info-column h1");
    }

    findChapterTitle(dom) {
        return dom.querySelector("h2.mbs_posts_title");
    }

    findCoverImageUrl(dom) {
        return util.extractImgSrc(dom.querySelector("img.story-cover")) ?? null;
    }

    getInformationEpubItemChildNodes(dom) {
        return [...dom.querySelectorAll("div.story-synopsis p")];
    }

    extractDescription(dom) {
        let temp = dom.querySelector("div.story-synopsis");
        let toRemove = temp.querySelectorAll(".jum");
        for (let element of toRemove) {
            element.remove();
        }
        return temp.textContent.trim();
    }
}
