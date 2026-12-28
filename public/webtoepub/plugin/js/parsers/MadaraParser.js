"use strict";

parserFactory.register("listnovel.com", () => new MadaraParser());
parserFactory.register("novelnice.com", () => new NovelniceParser());
parserFactory.register("novelfreely.com", () => new NovelFreelyParser());
//dead url
parserFactory.register("wuxiaworld.site", () => new MadaraParser());
//dead url
parserFactory.register("pery.info", () => new MadaraParser());
parserFactory.register("morenovel.net", () => new MadaraParser());
parserFactory.register("nightcomic.com", () => new MadaraParser());
//dead url
parserFactory.register("webnovel.live", () => new MadaraParser());
//dead url
parserFactory.register("noveltrench.com", () => new MadaraParser());
//dead url
parserFactory.register("mangabob.com", () => new MadaraParser());

parserFactory.register("indratranslations.com", () => new KdtnovelsParser());

parserFactory.registerRule(
    (url, dom) => MadaraParser.isMadaraTheme(dom) * 0.6,
    () => new MadaraParser()
);

class MadaraParser extends WordpressBaseParser {
    constructor() {
        super();
    }

    static isMadaraTheme(dom) {
        return 0 < dom.querySelectorAll("li.wp-manga-chapter a").length;
    }

    async getChapterUrls(dom) {
        let chapters = [...dom.querySelectorAll("li.wp-manga-chapter a:not([title])")]
            .map(a => util.hyperLinkToChapter(a)).reverse();
        
        if (chapters.length > 0) {
            return chapters;
        }

        // Try extracting using AJAX if not found in static DOM (standard for Madara dynamic loading)
        try {
            let mangaId = dom.querySelector("input[name='manga_id'], #manga-chapters-holder[data-id], .wp-manga-action-btn[data-post]")?.value || 
                          dom.querySelector("#manga-chapters-holder")?.getAttribute("data-id") ||
                          dom.querySelector(".wp-manga-action-btn")?.getAttribute("data-post");
            
            if (!mangaId) {
                let scripts = [...dom.querySelectorAll("script")].map(s => s.textContent).join("\n");
                let match = scripts.match(/manga_id\s*:\s*["']?(\d+)["']?/) || 
                            scripts.match(/post_id\s*:\s*["']?(\d+)["']?/) ||
                            scripts.match(/mangaId\s*:\s*["']?(\d+)["']?/);
                if (match) {
                    mangaId = match[1];
                }
            }

            if (!mangaId) {
                let bodyClass = dom.body?.className || "";
                let match = bodyClass.match(/postid-(\d+)/) || bodyClass.match(/parent-manga-id-(\d+)/);
                if (match) {
                    mangaId = match[1];
                }
            }

            if (mangaId) {
                let baseUrl = dom.baseURI || this.state.chapterListUrl;
                let ajaxUrl = new URL("/wp-admin/admin-ajax.php", baseUrl).href;
                let response = await HttpClient.wrapFetch(ajaxUrl, {
                    fetchOptions: {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/x-www-form-urlencoded"
                        },
                        body: `action=manga_get_chapters&manga=${mangaId}`
                    }
                });
                let ajaxDom = response.responseXML;
                if (!ajaxDom && response.responseText) {
                    ajaxDom = new DOMParser().parseFromString(response.responseText, "text/html");
                }
                if (ajaxDom) {
                    chapters = [...ajaxDom.querySelectorAll("li.wp-manga-chapter a:not([title])")]
                        .map(a => util.hyperLinkToChapter(a)).reverse();
                }
            }

            // Fallback: try direct ajax/chapters/ endpoint if admin-ajax didn't return chapters
            if (chapters.length === 0) {
                let baseUrl = dom.baseURI || this.state.chapterListUrl;
                let altAjaxUrl = baseUrl.replace(/\/?$/, "/ajax/chapters/");
                let response = await HttpClient.wrapFetch(altAjaxUrl, {
                    fetchOptions: {
                        method: "POST"
                    }
                });
                let ajaxDom = response.responseXML;
                if (!ajaxDom && response.responseText) {
                    ajaxDom = new DOMParser().parseFromString(response.responseText, "text/html");
                }
                if (ajaxDom) {
                    let pickLinks = (d) => [...d.querySelectorAll("li.wp-manga-chapter a:not([title])")]
                        .map(a => util.hyperLinkToChapter(a));
                    let allLinks = pickLinks(ajaxDom);
                    // Paginated variant (e.g. novelnice, backend tocMadara):
                    // the page-1 fragment announces "Page 1 of N" and serves
                    // the remaining newest-first blocks via POST ?t={page}.
                    // Only when pagination is announced; otherwise this
                    // behaves exactly as before (single page, reversed).
                    let fragText = response.responseText || "";
                    if (!fragText && ajaxDom.body) {
                        fragText = ajaxDom.body.textContent || "";
                    }
                    let totalPages = parseInt((fragText.match(/Page\s*1\s*of\s*(\d+)/i) || [])[1] || "1", 10);
                    for (let el of ajaxDom.querySelectorAll("[data-page]")) {
                        let n = parseInt(el.getAttribute("data-page"), 10);
                        if (!isNaN(n)) {
                            totalPages = Math.max(totalPages, n);
                        }
                    }
                    for (let p = 2; p <= Math.min(totalPages, 60); p++) {
                        try {
                            let r2 = await HttpClient.wrapFetch(`${altAjaxUrl}?t=${p}`, {
                                fetchOptions: { method: "POST" }
                            });
                            let d2 = r2.responseXML;
                            if (!d2 && r2.responseText) {
                                d2 = new DOMParser().parseFromString(r2.responseText, "text/html");
                            }
                            if (!d2) {
                                break;
                            }
                            let more = pickLinks(d2);
                            if (more.length === 0) {
                                break;
                            }
                            allLinks = allLinks.concat(more);
                        } catch (e) {
                            break;
                        }
                    }
                    chapters = allLinks.reverse();
                }
            }
        } catch (e) {
            console.warn("[WebToEpub] Madara AJAX chapter list extraction failed:", e);
        }

        return chapters;
    }

    findContent(dom) {
        let content =
            dom.querySelector(".reading-content .text-left") ||
            dom.querySelector("div.reading-content");

        for (let i of content.querySelectorAll("img")) {
            let data_src = i.getAttribute("data-src");
            if (!util.isNullOrEmpty(data_src) && util.isNullOrEmpty(i.src)) {
                i.src = data_src.trim();
            }
        }
        return content;
    }

    extractAuthor(dom) {
        let authorLabel = dom.querySelector("div.author-content a");
        return (authorLabel === null) ? super.extractAuthor(dom) : authorLabel.textContent;
    }
	
    extractSubject(dom) {
        let tags = [...dom.querySelectorAll("div .genres-content [rel='tag']")];
        return tags.map(e => e.textContent.trim()).join(", ");
    }

    extractDescription(dom) {
        let descriptionElement = dom.querySelector(".summary__content");
        return descriptionElement === null ? "" : descriptionElement.textContent.trim();
    }
    
    removeUnwantedElementsFromContentElement(element) {
        util.removeChildElementsMatchingSelector(element, "div.addtoany_share_save_container, div.code-block");
        super.removeUnwantedElementsFromContentElement(element);
    }

    findChapterTitle(dom) {
        return dom.querySelector("ol.breadcrumb li.active, .wp-manga-chapter.reading a").textContent;
    }
 
    findCoverImageUrl(dom) {
        return util.getFirstImgSrc(dom, "div.summary_image");
    }

    getInformationEpubItemChildNodes(dom) {
        let nodes = [...dom.querySelectorAll("div.summary__content")];
        if (nodes.length === 0) {
            nodes = [...dom.querySelectorAll("div.manga-summary p")];
        }
        if (nodes.length === 0) {
            nodes = [...dom.querySelectorAll("div.excerpt-content p")];
        }
        return nodes;
    }

    cleanInformationNode(node) {
        util.removeChildElementsMatchingSelector(node, "script");
    }
}

class MadaraVariantParser extends MadaraParser {
    async getChapterUrls(dom) {
        return [...dom.querySelectorAll("li.wp-manga-chapter a:not([title], [data-locked='1'])")]
            .map(a => this.hyperLinkToChapter(a)).reverse();
    }

    hyperLinkToChapter(link, newArc) {
        let retVal = util.hyperLinkToChapter(link, newArc);
        let uri = retVal.sourceUrl;
        if (!uri || link.attributes.href.value == "#") //search for alternate URLs if typical link fails
        {
            uri = null;
            if (link.dataset.link)
            {
                retVal.sourceUrl = link.dataset.link;
            }
            else
            {
                [...link.attributes].forEach(attr => {
                    try {
                        uri = new URL(attr.value);
                    } catch (_)
                    {
                        //Failed to detect URL in Attribute.
                    }
                });
                if (uri && uri.href)
                {
                    retVal.sourceUrl = uri.href;
                }
            }
        }

        return retVal;
    }
    
    findChapterTitle(dom) {
        return dom.querySelector(".main-col h1:not(.menu-title)").textContent;
    }
}

class KdtnovelsParser extends MadaraParser {
    findChapterTitle(dom) {
        return dom.querySelector("h3.chapter-name");
    }
}

class NovelniceParser extends MadaraParser {
    constructor() {
        super();
    }

    // NovelNice moved from WordPress/Madara to a Next.js design: the novel
    // page shows only chapter 1 plus the latest 50, and the full list is
    // paginated at /read/{slug}/chapters?page=N (100 per page).
    async getChapterUrls(dom) {
        let slug = null;
        for (let a of dom.querySelectorAll('a[href*="/read/"]')) {
            let m = (a.getAttribute("href") || "").match(/\/read\/([a-z0-9][a-z0-9-]*)/i);
            if (m) { slug = m[1]; break; }
        }
        if (!slug) return super.getChapterUrls(dom);
        let byNum = new Map();
        // Page 1 states the page count ("Page 1 / 27"); fetch the rest
        // 3 at a time. Sequentially, a 2,600-chapter book outlived the
        // reader's wait and failed (2026-12-28).
        let totalPages = 0;
        const fetchPage = async (page) => {
            try {
                return (await HttpClient.fetchHtml(`https://novelnice.com/read/${slug}/chapters?page=${page}`)).responseXML;
            } catch (e) {
                return null;
            }
        };
        for (let page = 1; page <= 80; page++) {
            let pageDom = await fetchPage(page);
            if (!pageDom) break;
            if (page === 1) {
                let pm = (pageDom.body ? pageDom.body.textContent : "").match(/Page\s+1\s*\/\s*(\d+)/);
                if (pm) totalPages = Math.min(80, parseInt(pm[1], 10));
            }
            let added = 0;
            for (let a of pageDom.querySelectorAll('a[href*="/chapter-"]')) {
                let cm = (a.getAttribute("href") || "").match(new RegExp(`/read/${slug}/chapter-(\\d+)`, "i"));
                if (!cm) continue;
                let n = parseInt(cm[1], 10);
                if (byNum.has(n)) continue;
                let ps = a.querySelectorAll("p");
                let sub = ps.length > 1 ? ps[1].textContent.replace(/\s+/g, " ").trim() : "";
                sub = sub.replace(new RegExp(`^${n}\\s+Chapter\\s+${n}\\s+`, "i"), "").replace(new RegExp(`^Chapter\\s+${n}\\s*[:\\-]?\\s*`, "i"), "");
                byNum.set(n, {
                    sourceUrl: `https://novelnice.com/read/${slug}/chapter-${n}`,
                    title: sub ? `Chapter ${n}: ${sub}` : `Chapter ${n}`,
                    newArc: null
                });
                added++;
            }
            if (added === 0) break;
            if (totalPages > page) {
                // Remaining stated pages, 3 at a time, merged in page order
                // by the sort below. A page that fails leaves a gap the
                // count check after the loop reports as incomplete.
                let rest = [];
                for (let p = page + 1; p <= totalPages; p++) rest.push(p);
                for (let i = 0; i < rest.length; i += 3) {
                    let doms = await Promise.all(rest.slice(i, i + 3).map(fetchPage));
                    for (let d of doms) {
                        if (!d) continue;
                        for (let a of d.querySelectorAll('a[href*="/chapter-"]')) {
                            let cm = (a.getAttribute("href") || "").match(new RegExp(`/read/${slug}/chapter-(\\d+)`, "i"));
                            if (!cm) continue;
                            let n = parseInt(cm[1], 10);
                            if (byNum.has(n)) continue;
                            let ps = a.querySelectorAll("p");
                            let sub = ps.length > 1 ? ps[1].textContent.replace(/\s+/g, " ").trim() : "";
                            sub = sub.replace(new RegExp(`^${n}\\s+Chapter\\s+${n}\\s+`, "i"), "").replace(new RegExp(`^Chapter\\s+${n}\\s*[:\\-]?\\s*`, "i"), "");
                            byNum.set(n, {
                                sourceUrl: `https://novelnice.com/read/${slug}/chapter-${n}`,
                                title: sub ? `Chapter ${n}: ${sub}` : `Chapter ${n}`,
                                newArc: null
                            });
                        }
                    }
                }
                break;
            }
        }
        if (byNum.size === 0) return super.getChapterUrls(dom);
        return [...byNum.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    }

    findContent(dom) {
        let prose = dom.querySelector(".chapter-prose");
        if (prose != null && prose.textContent.trim().length > 0) {
            return prose;
        }

        let content = dom.querySelector(".reading-content");
        if (content != null && content.textContent.trim().length > 0) {
            return content;
        }
        
        let textLeft = dom.querySelector(".text-left");
        if (textLeft != null && textLeft.textContent.trim().length > 0) {
            return textLeft;
        }

        let chapterContent = dom.querySelector(".chapter-content");
        if (chapterContent != null && chapterContent.textContent.trim().length > 0) {
            return chapterContent;
        }

        let entryContent = dom.querySelector(".entry-content");
        if (entryContent != null && entryContent.textContent.trim().length > 0) {
            return entryContent;
        }
        
        let chaContent = dom.querySelector(".cha-content");
        if (chaContent != null && chaContent.textContent.trim().length > 0) {
            return chaContent;
        }

        let idChapterContent = dom.querySelector("#chapter-content");
        if (idChapterContent != null && idChapterContent.textContent.trim().length > 0) {
            return idChapterContent;
        }

        let cBlogPost = dom.querySelector(".c-blog-post");
        if (cBlogPost != null && cBlogPost.textContent.trim().length > 0) {
            return cBlogPost;
        }

        return super.findContent(dom);
    }
}

class NovelFreelyParser extends Parser {
    constructor() {
        super();
    }

    // NovelFreely (Next.js): chapter URLs carry UUIDs, so the TOC pages
    // (?page=N, 20 chapters each) must be harvested. Each page embeds the
    // chapter list as RSC flight JSON with id/serial/title.
    async getChapterUrls(dom) {
        let slug = null;
        for (let a of dom.querySelectorAll('a[href*="/novel/"]')) {
            let m = (a.getAttribute("href") || "").match(/\/novel\/([a-z0-9][a-z0-9-]*)/i);
            if (m) { slug = m[1]; break; }
        }
        if (!slug) return [];
        let html = dom.documentElement ? dom.documentElement.outerHTML : "";
        let totalPages = 0;
        let flatHtml = html.replace(/\\"/g, '"');
        let totalM = flatHtml.match(/"total"\s*:\s*(\d+)/) || flatHtml.match(/"numberOfPages"\s*:\s*(\d+)/);
        if (totalM) totalPages = Math.ceil(parseInt(totalM[1], 10) / 20);
        for (let m of html.matchAll(/[?&]page=(\d+)/g)) totalPages = Math.max(totalPages, parseInt(m[1], 10));
        let bySerial = new Map();
        let take = (text) => {
            let flat = String(text || "").replace(/\\"/g, '"');
            let re = /"id":"(chapter-(\d+)-[^"]+)","serial":(\d+),[\s\S]{0,400}?"title":"([^"]*)"/g;
            let m;
            while ((m = re.exec(flat))) {
                let serial = parseInt(m[3], 10);
                if (bySerial.has(serial)) continue;
                bySerial.set(serial, {
                    sourceUrl: `https://novelfreely.com/novel/${slug}/chapter/${m[1]}`,
                    title: m[4].replace(/\s+/g, " ").trim() || `Chapter ${serial}`,
                    newArc: null
                });
            }
        };
        take(html);
        const BATCH = 32;
        for (let start = 2; start <= 2000; start += BATCH) {
            if (totalPages && start > totalPages) break;
            let pages = [];
            let last = totalPages ? Math.min(start + BATCH, totalPages + 1) : start + BATCH;
            for (let p = start; p < last; p++) pages.push(p);
            let texts = await Promise.all(pages.map(async (p) => {
                try {
                    let d = (await HttpClient.fetchHtml(`https://novelfreely.com/novel/${slug}?page=${p}`)).responseXML;
                    return d && d.documentElement ? d.documentElement.outerHTML : "";
                } catch (e) {
                    return "";
                }
            }));
            let before = bySerial.size;
            for (let t of texts) take(t);
            if (bySerial.size === before) break;
        }
        if (bySerial.size === 0) return [];
        return [...bySerial.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    }

    findContent(dom) {
        let article = dom.querySelector("article#chapter-content") || dom.querySelector("article");
        if (article != null && article.textContent.trim().length > 0) {
            let ps = article.querySelectorAll("p");
            let last = ps[ps.length - 1];
            if (last && /^(next chapter|previous chapter)$/i.test(last.textContent.trim())) last.remove();
            return article;
        }
        return dom.body;
    }
}
