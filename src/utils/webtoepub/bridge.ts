import { CORS_PROXY_LIST } from '../localWorker';
import { getBackendUrl } from '@/utils/backend';
import { getRecentDownloads } from '@/utils/recentDownloads';
import { SUPPORTED_HOST_SET } from '../supportedHosts';
import { isChapterResult, resultKey } from '../novelSearch';
import { dedupeLibraryBooks, chaptersFromLibraryPath } from '../libraryDedupe';

// Objects of the plugin engine in the hidden iframe: plain, untyped JavaScript.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type EngineObject = any;

/**
 * Bridge to the vendored WebToEpub engine (public/webtoepub/index.html).
 *
 * We load the full engine inside a hidden same-origin iframe so all the
 * self-registering parsers keep working exactly as they do upstream, then
 * drive it programmatically from our React UI via contentWindow globals.
 */

export interface EngineChapter {
  id: string;
  url: string;
  title: string;
}

export interface EngineMetadata {
  title?: string;
  author?: string;
  description?: string;
  language?: string;
  fileName?: string;
  coverUrl?: string;
  tocUrl?: string;
}

// Minimal type describing the globals we touch inside the iframe.
type EngineWindow = Window & {
  main?: {
    onLoadAndAnalyseButtonClick: () => Promise<void>;
    fetchContentAndPackEpub: () => Promise<void>;
    getPackEpubButton: () => HTMLButtonElement;
    getUserPreferences: () => unknown;
    resetUI: () => void;
  };
  parser?: {
    state: {
      webPages: Map<string, { sourceUrl: string; title: string; isIncludeable?: boolean }>;
      chapterListUrl?: string;
    };
    setPagesToFetch: (
      chapters: Array<{ sourceUrl: string; title: string; isIncludeable?: boolean }>
    ) => void;
    onStartCollecting?: () => void;
  };
  parserFactory?: {
    parsers: Map<string, unknown>;
    fetch?: (url: string, dom?: Document) => unknown;
  };
  util?: {
    sleepController: AbortController;
  };
  HttpClient?: {
    wrapFetch: (url: string) => Promise<{ responseXML?: Document; responseText?: string }>;
  };
  SiteSearchEngine?: {
    search: (
      query: string,
      startIndex?: number,
      targetResultCount?: number,
      includeSecondary?: boolean,
      onProgress?: (site: string, status: string) => void,
      onResults?: (results: EngineSearchResult[]) => void
    ) => Promise<{ results: EngineSearchResult[]; nextIndex: number }>;
  };
  workInProgress?: boolean;
  HFLibrary?: {
    getTelegramCatalog: () => Promise<HFBookEntry[]>;
    getCatalog: () => Promise<HFBookEntry[]>;
    downloadBook: (epubPath: string, repoId: string) => Promise<Blob>;
    getCoverUrl: (coverPath: string, repoId: string) => Promise<string>;
  };
  ArchiveLibrary?: new () => ArchiveLibraryInstance;
  MegaLibrary?: new () => MegaLibraryInstance;
  mega?: { File: { fromURL: (url: string) => Promise<MegaNode> } };
};

export interface HFBookEntry {
  id: string;
  title: string;
  author?: string;
  description?: string;
  epubPath: string;
  coverPath?: string;
  uploadedAt?: string;
  size?: number;
  repoId: string;
}

interface ArchiveLibraryInstance {
  loadRoot: () => Promise<void>;
  folders: Record<string, Array<{ name: string; path: string; size: number; url: string }>>;
}

interface MegaLibraryInstance {
  epubFiles: MegaNode[];
}

interface MegaNode {
  name?: string;
  directory?: boolean;
  children?: MegaNode[];
  size?: number;
  loadAttributes: () => Promise<void>;
  downloadBuffer: () => Promise<ArrayBuffer>;
}

export interface EngineSearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
  author?: string;
}

export interface EnginePackProgress {
  current: number;
  total: number;
  message: string;
}


let iframe: HTMLIFrameElement | null = null;
let readyPromise: Promise<EngineWindow> | null = null;

const HF_OLD_REPO_ID = 'Amono5667/webtoepub-library';

function withTimeout(url: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...init, signal: controller.signal }).finally(() => {
    window.clearTimeout(timer);
  });
}

function buildProxyUrl(proxyBase: string, targetUrl: string): string {
  const encodedSuffixes = ['?url=', '?quest=', '&url='];
  const needsEncoding = encodedSuffixes.some((suffix) => proxyBase.endsWith(suffix));
  return needsEncoding ? proxyBase + encodeURIComponent(targetUrl) : proxyBase + targetUrl;
}

async function fetchTextWithProxyFallback(url: string, timeoutMs = 15_000): Promise<string> {
  try {
    const direct = await withTimeout(url, { cache: 'no-store' }, timeoutMs);
    if (direct.ok) return await direct.text();
  } catch {
    /* CORS or network failure — try proxies below */
  }

  let lastError: unknown = null;

  for (const proxy of CORS_PROXY_LIST) {
    try {
      const response = await withTimeout(buildProxyUrl(proxy.url, url), { cache: 'no-store' }, timeoutMs);
      if (!response.ok) {
        lastError = new Error(`${proxy.name} returned ${response.status}`);
        continue;
      }
      return await response.text();
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('All library proxies failed');
}

async function fetchJsonWithProxyFallback<T>(url: string, timeoutMs = 15_000): Promise<T> {
  const text = await fetchTextWithProxyFallback(url, timeoutMs);
  return JSON.parse(text) as T;
}

function makeHfFileUrl(repoId: string, path: string): string {
  return `https://huggingface.co/datasets/${repoId}/resolve/main/${path}`;
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = window.atob(base64.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return new Blob([buffer], { type: mimeType });
}

async function ensureIframe(): Promise<EngineWindow> {
  if (!readyPromise) {
  readyPromise = new Promise<EngineWindow>((resolve, rejectRaw) => {
    const el = document.createElement('iframe');
    // A failed load must not stick: drop it so the next try starts fresh.
    const reject = (err: Error) => {
      readyPromise = null;
      iframe = null;
      try { el.remove(); } catch { /* ignore */ }
      rejectRaw(err);
    };
    el.src = import.meta.env.BASE_URL + 'webtoepub/plugin/popup.html?wte=1';
    el.setAttribute('aria-hidden', 'true');
    el.style.position = 'fixed';
    el.style.left = '-10000px';
    el.style.top = '-10000px';
    el.style.width = '1024px';
    el.style.height = '768px';
    el.style.border = '0';
    el.style.pointerEvents = 'none';

    const failTimer = window.setTimeout(() => {
      reject(new Error('The converter is still loading on a slow connection. Please try again.'));
    }, 90_000);

    el.addEventListener('load', () => {
      // Give the deferred scripts time to run and register parsers.
      const win = el.contentWindow as EngineWindow | null;
      if (!win) {
        window.clearTimeout(failTimer);
        reject(new Error('Iframe has no contentWindow'));
        return;
      }
      // Inject our AI proxy endpoint (Lovable AI Gateway -> NVIDIA) so
      // AiClient uses it for search fallback and selector autocomplete.
      try {
        const supaUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined) || '';
        const anon = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) || '';
        if (supaUrl) {
          (win as unknown as Record<string, unknown>).LOVABLE_AI_ENDPOINT = `${supaUrl}/functions/v1/ai-parse`;
          if (anon) (win as unknown as Record<string, unknown>).LOVABLE_AI_ANON_KEY = anon;
          (win as unknown as Record<string, unknown>).LOVABLE_AI_MODEL = 'google/gemini-2.5-flash';
        }
      } catch { /* ignore */ }
      const started = Date.now();
      const poll = () => {
        const ready = (win as unknown as { __WTE_READY?: boolean }).__WTE_READY;
        if (ready && win.main && win.parserFactory) {
          try {
            const backendEnabled = localStorage.getItem('backendEnabled') !== 'false';
            if (backendEnabled && (win as EngineObject).HttpClient) {
              const base = (localStorage.getItem('backendUrl') || 'https://link-to-epub-37130-dfa858b712fc.herokuapp.com').replace(/\/$/, '');
              const herokuProxy = { name: 'Heroku Proxy', url: `${base}/api/proxy?url=` };
              const HttpClient = (win as EngineObject).HttpClient;
              if (HttpClient.CORS_PROXIES) {
                HttpClient.CORS_PROXIES = HttpClient.CORS_PROXIES.filter((p: EngineObject) => p.name !== 'Heroku Proxy');
                HttpClient.CORS_PROXIES.unshift(herokuProxy);
                HttpClient.corsProxyUrl = herokuProxy.url;
              }
            }
          } catch { /* ignore */ }
          window.clearTimeout(failTimer);
          resolve(win);
          return;
        }
        if (Date.now() - started > 80_000) {
          window.clearTimeout(failTimer);
          reject(new Error('Engine globals never appeared'));
          return;
        }
        window.setTimeout(poll, 100);
      };
      poll();
    });


    document.body.appendChild(el);
    iframe = el;
  });
  }



  const win = await readyPromise;
  if (win.util && win.util.sleepController?.signal?.aborted) {
    win.util.sleepController = new AbortController();
  }
  return win;
}

function setInput(win: EngineWindow, id: string, value: string) {
  const doc = win.document;
  const el = doc.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
  if (el) {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

async function waitForParser(win: EngineWindow, timeoutMs = 60_000) {
  const started = Date.now();
  const winAny = win as unknown as {
    ErrorLog?: { queue?: unknown[]; showErrorMessage?: (m: unknown) => void };
    __WTE_LAST_ERROR?: string | null;
  };
  // Reset any prior captured error and hook ErrorLog so failures surface fast.
  winAny.__WTE_LAST_ERROR = null;
  try {
    const el = winAny.ErrorLog;
    if (el && el.showErrorMessage && !(el as { __WTE_HOOKED?: boolean }).__WTE_HOOKED) {
      const original = el.showErrorMessage.bind(el);
      el.showErrorMessage = (msg: unknown) => {
        try {
          const text =
            typeof msg === 'string'
              ? msg
              : (msg as { message?: string; toString?: () => string })?.message ||
                String(msg);
          winAny.__WTE_LAST_ERROR = text;
        } catch { /* ignore */ }
        return original(msg);
      };
      (el as { __WTE_HOOKED?: boolean }).__WTE_HOOKED = true;
    }
    // Also clear any queued messages from a prior run.
    if (el && Array.isArray(el.queue)) el.queue.length = 0;
  } catch { /* ignore */ }

  while (Date.now() - started < timeoutMs) {
    const p = win.parser;
    if (p && p.state && p.state.webPages && p.state.webPages.size > 0) return p;

    // Bail out immediately if the engine reported an error.
    const err =
      winAny.__WTE_LAST_ERROR ||
      (Array.isArray(winAny.ErrorLog?.queue) && winAny.ErrorLog!.queue!.length > 0
        ? (() => {
            const m = winAny.ErrorLog!.queue![0] as
              | string
              | { message?: string; toString?: () => string };
            return typeof m === 'string' ? m : m?.message || String(m);
          })()
        : null);
    if (err) {
      throw new Error(String(err).slice(0, 500));
    }

    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error(
    'Timed out waiting for chapter list. The site may be blocked by Cloudflare/anti-bot protection, or is not supported.'
  );
}

/**
 * Load the TOC URL through the engine and return the discovered chapter list.
 */
export async function engineFetchToc(url: string): Promise<EngineChapter[]> {
  const win = await ensureIframe();
  if (!win.main) throw new Error('Engine not ready');

  // Reset previous state
  try {
    win.main.resetUI();
  } catch {
    /* ignore */
  }

  (win as unknown as { parser?: unknown }).parser = undefined;
  setInput(win, 'startingUrlInput', url);
  await win.main.onLoadAndAnalyseButtonClick();
  const parser = await waitForParser(win);

  const chapters: EngineChapter[] = [];
  let i = 0;
  parser.state.webPages.forEach(page => {
    chapters.push({
      id: `${i}-${page.sourceUrl}`,
      url: page.sourceUrl,
      title: (page.title || `Chapter ${i + 1}`).trim(),
    });
    i++;
  });
  return chapters;
}

/**
 * Streaming version of engineFetchToc.
 * Fires onBatch() each time the engine discovers new chapters so the UI
 * can show them appearing live, exactly like the Live Reader.
 */
export async function engineFetchTocLive(
  url: string,
  onBatch: (chapters: EngineChapter[]) => void,
  timeoutMs = 60_000,
  signal?: AbortSignal
): Promise<EngineChapter[]> {
  const win = await ensureIframe();
  if (!win.main) throw new Error('Engine not ready');

  try { win.main.resetUI(); } catch { /* ignore */ }
  (win as unknown as { parser?: unknown }).parser = undefined;
  setInput(win, 'startingUrlInput', url);

  // Hook error log so failures surface immediately.
  const winAny = win as unknown as {
    ErrorLog?: { queue?: unknown[]; showErrorMessage?: (m: unknown) => void; __WTE_HOOKED?: boolean };
    __WTE_LAST_ERROR?: string | null;
  };
  winAny.__WTE_LAST_ERROR = null;
  try {
    const el = winAny.ErrorLog;
    if (el?.showErrorMessage && !el.__WTE_HOOKED) {
      const orig = el.showErrorMessage.bind(el);
      el.showErrorMessage = (msg: unknown) => {
        try {
          winAny.__WTE_LAST_ERROR =
            typeof msg === 'string' ? msg : (msg as { message?: string })?.message || String(msg);
        } catch { /* ignore */ }
        return orig(msg);
      };
      el.__WTE_HOOKED = true;
    }
    if (el && Array.isArray(el.queue)) el.queue.length = 0;
  } catch { /* ignore */ }

  // Start the engine click WITHOUT blocking — we will poll in parallel.
  let engineDone = false;
  let engineError: unknown = null;
  const enginePromise = win.main.onLoadAndAnalyseButtonClick()
    .then(() => { engineDone = true; })
    .catch((error) => {
      engineDone = true;
      engineError = error;
    });

  const seen = new Set<string>();
  const all: EngineChapter[] = [];
  const started = Date.now();
  let lastSize = 0;
  let stableTicks = 0;

  // Poll every 300 ms, streaming new chapters as they appear.
  while (Date.now() - started < timeoutMs) {
    if (signal?.aborted) {
      // Race loser (reader auto-adapt): stop polling and reset the engine.
      try { win.main.resetUI(); } catch { /* ignore */ }
      throw new DOMException('Aborted', 'AbortError');
    }
    await new Promise(r => setTimeout(r, 300));

    // Bail on engine error.
    const err = winAny.__WTE_LAST_ERROR ||
      (Array.isArray(winAny.ErrorLog?.queue) && (winAny.ErrorLog!.queue!.length > 0)
        ? (() => {
            const m = winAny.ErrorLog!.queue![0] as string | { message?: string };
            return typeof m === 'string' ? m : m?.message || String(m);
          })()
        : null);
    if (err) throw new Error(String(err).slice(0, 500));

    const p = win.parser;
    const size = p?.state?.webPages?.size ?? 0;

    if (size > 0) {
      const batch: EngineChapter[] = [];
      let idx = 0;
      p!.state.webPages.forEach(page => {
        if (!seen.has(page.sourceUrl)) {
          seen.add(page.sourceUrl);
          const ch: EngineChapter = {
            id: `${all.length + batch.length}-${page.sourceUrl}`,
            url: page.sourceUrl,
            title: (page.title || `Chapter ${all.length + batch.length + 1}`).trim(),
          };
          batch.push(ch);
        }
        idx++;
      });

      if (batch.length > 0) {
        all.push(...batch);
        onBatch(batch);
      }

      // Stable = size unchanged after the engine has finished. Do not stop just
      // because the first TOC page is stable; paginated sites such as
      // FreeWebNovel intentionally wait between AJAX TOC pages.
      if (size === lastSize) {
        stableTicks++;
        if (engineDone && stableTicks >= 2) break;
      } else {
        stableTicks = 0;
        lastSize = size;
      }
    } else if (engineDone) {
      break;
    }
  }

  // Await the engine promise so any thrown errors surface.
  await enginePromise;
  if (engineError && all.length === 0) {
    throw engineError instanceof Error ? engineError : new Error(String(engineError));
  }

  if (all.length === 0) {
    throw new Error(
      'Timed out waiting for chapter list. The site may be blocked by Cloudflare/anti-bot protection, or is not supported.'
    );
  }

  return all;
}





/**
 * Regenerate the engine's pagesToFetch from the user's selected/reordered
 * chapter list, then trigger fetch+pack+download.
 */
export async function enginePackEpub(
  orderedChapters: EngineChapter[],
  metadata: EngineMetadata,
  onProgress?: (p: EnginePackProgress) => void,
  prefetchedHtml?: Map<string, string>
): Promise<void> {
  const win = await ensureIframe();
  if (!win.main) throw new Error('Engine not ready');

  // If the engine parser hasn't been initialized (because we used the fast path),
  // we must initialize it now so the engine knows how to pack the EPUB for this site.
  if (!win.parser && metadata.tocUrl) {
    try { win.main.resetUI(); } catch { /* ignore */ }
    (win as unknown as { parser?: unknown }).parser = undefined;
    setInput(win, 'startingUrlInput', metadata.tocUrl);
    await win.main.onLoadAndAnalyseButtonClick();
    await waitForParser(win);
  }

  if (!win.parser) throw new Error('Engine has no active parser');

  // Apply metadata to the engine's form fields
  if (metadata.title) setInput(win, 'titleInput', metadata.title);
  if (metadata.author) setInput(win, 'authorInput', metadata.author);
  if (metadata.description) setInput(win, 'descriptionInput', metadata.description);
  if (metadata.language) setInput(win, 'languageInput', metadata.language);
  if (metadata.coverUrl) setInput(win, 'coverImageUrlInput', metadata.coverUrl);
  const fileName =
    metadata.fileName ||
    (metadata.title ? `${metadata.title}.epub` : 'novel.epub');
  setInput(win, 'fileNameInput', fileName);

  // Replace the engine's pagesToFetch with our ordered selection.
  const rebuilt = orderedChapters.map(c => ({
    sourceUrl: c.url,
    title: c.title,
    isIncludeable: true,
  }));
  win.parser.setPagesToFetch(rebuilt);

  // ── Parallel chapter fetching. The engine defaults to 1 chapter at a time
  // with an 800ms pause between each. Sites whose parser declares a custom
  // throttle (> 500ms) are rate-sensitive and get a small pool; everything
  // else fetches 10 chapters per group with a short pause between groups.
  try {
    const p = win.parser as EngineObject;
    const host = (() => { try { return new URL(orderedChapters[0]?.url || metadata.tocUrl || '').hostname; } catch { return ''; } })();
    const RATE_LIMITED = /(freewebnovel\.com|novelfull(l)?\.(net|com)|allnovelfull|allnovelnext|allnovel\.org|novelfire\.net|novelhall\.com|scribblehub\.com|novelgo\.id|novgo\.net|novelcodex\.com|novel-?next\.(com|net)|novel-?bin\.(com|net)|novelbin\.(com|me|net)|novelmax\.net|novelgate\.net|novelhulk\.net|fanfiction\.net|archiveofourown\.org|akknovel\.com|readlightnovel\.me)$/i;
    const siteThrottle = Number(p.minimumThrottle) || 500;
    const gentle = siteThrottle > 500 || RATE_LIMITED.test(host);
    p.maxSimultanousFetchSize = gentle ? 2 : 10;
    if (!gentle) {
      p.minimumThrottle = 200;
      const prefs = p.userPreferences;
      if (prefs?.manualDelayPerChapter) prefs.manualDelayPerChapter.value = '200';
      if (prefs?.overrideMinimumDelay) prefs.overrideMinimumDelay.value = true;
    }
    console.log(`[engine] fetch pool=${p.maxSimultanousFetchSize} throttle=${gentle ? siteThrottle : 200}ms host=${host}`);
  } catch { /* ignore */ }

  // Also sync the DOM checkboxes so any UI-driven filter agrees with us.
  try {
    const doc = win.document;
    doc.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-chapter-url]').forEach(
      cb => {
        cb.checked = true;
      }
    );
  } catch {
    /* ignore – table may not have data attributes in this build */
  }

  // ── If caller pre-fetched chapters in parallel, intercept HttpClient.wrapFetch
  // so the engine reads from in-memory cache instead of making sequential requests.
  let origWrapFetch: ((url: string) => Promise<{ responseXML?: Document; responseText?: string }>) | null = null;
  if (prefetchedHtml && prefetchedHtml.size > 0 && win.HttpClient) {
    origWrapFetch = win.HttpClient.wrapFetch.bind(win.HttpClient);
    win.HttpClient.wrapFetch = async (url: string) => {
      const cached = prefetchedHtml.get(url);
      if (cached !== undefined) {
        return { responseText: `<html><body>${cached}</body></html>` };
      }
      return origWrapFetch!(url);
    };
  }

  // ── Intercept the engine's Download.save() so the blob is triggered from
  // the main window, not the hidden iframe. Some browsers refuse to allow
  // programmatic downloads initiated from an offscreen/hidden iframe.
  // We replace Download.save entirely so the engine never performs its own
  // anchor click (which produced a second, empty file).
  const iframeWin = win as unknown as Window & { URL: typeof URL; Download?: EngineObject };
  const origCreateObjectURL = iframeWin.URL.createObjectURL.bind(iframeWin.URL);
  let downloadIntercepted = false;

  const triggerParentDownload = (blob: Blob) => {
    const a = document.createElement('a');
    const url = URL.createObjectURL(new Blob([blob], { type: 'application/epub+zip' }));
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const engineDownload = iframeWin.Download;
  const origSave = engineDownload?.save;
  if (engineDownload && typeof origSave === 'function') {
    engineDownload.save = (blob: Blob) => {
      downloadIntercepted = true;
      triggerParentDownload(blob);
      return Promise.resolve();
    };
  } else {
    // Fallback: capture via createObjectURL and suppress the engine's anchor click.
    iframeWin.URL.createObjectURL = (obj: Blob | MediaSource): string => {
      if (!downloadIntercepted && obj && typeof (obj as Blob).size === 'number' &&
          (obj as Blob).type === 'application/epub+zip') {
        downloadIntercepted = true;
        iframeWin.URL.createObjectURL = origCreateObjectURL;
        const blob = obj as Blob;
        setTimeout(() => triggerParentDownload(blob), 0);
        // Return a non-downloadable URL so the engine's anchor click is a no-op.
        return 'about:blank';
      }
      return origCreateObjectURL(obj);
    };
  }


  // Poll the engine's <progress id="fetchProgress"> element and forward it.
  let pollTimer: number | null = null;
  if (onProgress) {
    const doc = win.document;
    pollTimer = window.setInterval(() => {
      const bar = doc.getElementById('fetchProgress') as HTMLProgressElement | null;
      const msg = doc.getElementById('progressString');
      if (bar) {
        onProgress({
          current: Number(bar.value) || 0,
          total: Number(bar.max) || orderedChapters.length,
          message: msg?.textContent || '',
        });
      }
    }, 500);
  }

  try {
    // Hook ErrorLog so we can extract the specific error if it fails
    const winAny = win as EngineObject;
    if (winAny.ErrorLog && Array.isArray(winAny.ErrorLog.queue)) {
      winAny.ErrorLog.queue.length = 0;
    }

    // Click the pack button to invoke the engine's full pipeline
    // (fetchContent → EpubPacker.assemble → Download.save).
    const btn = win.main.getPackEpubButton();
    if (!btn) throw new Error('Pack button not found in engine');
    btn.dataset.libclick = 'no';
    await win.main.fetchContentAndPackEpub.call(btn);

    if (!downloadIntercepted) {
      let errStr = 'EPUB generation failed before completion. Check if the site is blocking access.';
      if (winAny.ErrorLog && Array.isArray(winAny.ErrorLog.queue) && winAny.ErrorLog.queue.length > 0) {
        const msg = winAny.ErrorLog.queue[0];
        errStr = typeof msg === 'string' ? msg : msg?.message || String(msg);
      }
      throw new Error(errStr);
    }
  } finally {
    if (pollTimer !== null) window.clearInterval(pollTimer);
    // Always restore the patched engine internals
    if (engineDownload && typeof origSave === 'function') {
      engineDownload.save = origSave;
    }
    if (iframeWin.URL.createObjectURL !== origCreateObjectURL) {
      iframeWin.URL.createObjectURL = origCreateObjectURL;
    }
    // Restore wrapFetch if we patched it
    if (origWrapFetch && win.HttpClient) {
      win.HttpClient.wrapFetch = origWrapFetch;
    }
  }

}

/**
 * Abort an in-flight fetch/pack. Signals the engine's shared sleepController;
 * the fetch loop checks it between chapters and unwinds cleanly.
 */
export async function engineAbort(): Promise<void> {
  if (!readyPromise) return;
  const win = await readyPromise;
  try {
    win.util?.sleepController.abort();
  } catch {
    /* ignore */
  }
}

/**
 * Search novel sites via the engine's SiteSearchEngine.
 * Streams partial results; callbacks stop firing after cancelSearch().
 */
let searchCancelToken = 0;
export function cancelSearch() {
  searchCancelToken++;
}

export interface SearchProgress {
  done: number;
  total: number;
  found: number;
  site: string;
  status: string;
}

// Eight sites at a time through three proxies: enough to finish quickly, few
// enough that the browser's per-host connection limit does not starve them.
const SEARCH_CONCURRENCY = 8;
// Most sites answer within 3 s; searches that must open a session first
// (FanMTL and the Chinese form searches) take up to 9 s.
const PER_SITE_TIMEOUT_MS = 12000;

const EAST_ASIAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const EAST_ASIAN_SITES = /88xiaoshuo|ilwxs|ttshu8|xpaoshuba|piaotia|tianyabooks|xbanxia|syosetu/;

function promiseTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

export async function engineSearch(
  query: string,
  onResults?: (results: EngineSearchResult[]) => void,
  onProgress?: (site: string, status: string, progress?: SearchProgress) => void
): Promise<EngineSearchResult[]> {
  const win = await ensureIframe();
  const SSE: EngineObject = (win as EngineObject).SiteSearchEngine;
  if (!SSE) throw new Error('Search engine not ready');
  const myToken = ++searchCancelToken;
  const isLive = () => myToken === searchCancelToken;

  // Search only the verified-working sites (the 2026-10-30 prune set).
  // The engine's lists are already filtered to this set; this allowlist is
  // a second guard so results can never come from a non-working site.
  const allSites: EngineObject[] = [...(SSE.PRIMARY_SITES || []), ...(SSE.SECONDARY_SITES || [])]
    .filter((s: EngineObject) => SUPPORTED_HOST_SET.has(String(s.hostname || '').toLowerCase().replace(/^www\./, '')));

  // Non-blocking down-hosts check: grab local cache instantly without waiting for network/Supabase
  const downHosts = new Set<string>();
  try {
    const raw = localStorage.getItem('siteHealthCache_v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      const now = Date.now();
      for (const [h, item] of Object.entries(parsed as Record<string, { status: string; checkedAt: number }>)) {
        if ((item.status === 'down' || item.status === 'parked') && now - item.checkedAt < 7 * 24 * 3600 * 1000) {
          downHosts.add(h.toLowerCase());
        }
      }
    }
  } catch { /* ignore */ }

  // Sites in the query's own script first: they are the ones likely to know it.
  const asianQuery = EAST_ASIAN.test(query);
  const asianSite = (s: EngineObject) => EAST_ASIAN_SITES.test(String(s.hostname || ''));
  const sites = allSites
    .filter((s: EngineObject) => !downHosts.has(String(s.hostname || '').toLowerCase()))
    .sort((a, b) => Number(asianSite(b) === asianQuery) - Number(asianSite(a) === asianQuery));

  const seen = new Set<string>();
  const results: EngineSearchResult[] = [];
  let done = 0;
  const total = sites.length;
  const report = (site: string, status: string) => {
    if (isLive()) onProgress?.(site, status, { done, total, found: results.length, site, status });
  };
  report('Starting', `Searching ${total} sites…`);

  // Bounded parallelism: dozens of simultaneous cross-origin fetches choke the
  // browser's connection pool and make fast sites wait behind dead ones.
  let cursor = 0;
  const worker = async () => {
    while (isLive()) {
      const index = cursor++;
      if (index >= sites.length) return;
      const site = sites[index];
      let siteResults: EngineSearchResult[] = [];
      try {
        siteResults = await promiseTimeout(SSE.fetchSiteResults(site, query, { throwErrors: true }), PER_SITE_TIMEOUT_MS);
        // Blog searches return chapter posts; only book pages are useful.
        siteResults = siteResults.filter((r: EngineSearchResult) => r.url && r.title && !isChapterResult(r));
      } catch (e) {
        done++;
        report(site.name, (e as Error)?.message === 'timeout' ? 'timed out' : 'failed');
        continue;
      }
      if (!isLive()) return;
      const fresh: EngineSearchResult[] = [];
      for (const r of siteResults) {
        const key = resultKey(r.url);
        if (!seen.has(key)) {
          seen.add(key);
          results.push(r);
          fresh.push(r);
        }
      }
      done++;
      report(site.name, `found ${siteResults.length}`);
      if (fresh.length && isLive()) onResults?.(fresh);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(SEARCH_CONCURRENCY, sites.length) }, worker)
  );
  if (!isLive()) throw new Error('__cancelled__');
  return results;
}


export interface EngineBookInfo {
  title: string;
  author: string;
  description: string;
  coverUrl: string;
  language: string;
  fileName: string;
}

/** Read the currently-loaded book's metadata from engine DOM inputs. */
export async function engineGetBookInfo(): Promise<EngineBookInfo> {
  const win = await ensureIframe();
  const doc = win.document;
  const val = (id: string) =>
    (doc.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null)?.value?.trim() || '';
  return {
    title: val('titleInput'),
    author: val('authorInput'),
    description: val('descriptionInput'),
    coverUrl: val('coverImageUrlInput'),
    language: val('languageInput'),
    fileName: val('fileNameInput'),
  };
}

/**
 * Run the WebToEpub "Load & Analyse" flow for a URL and return the parser's
 * detected metadata (title, author, language, filename, cover, description).
 * This mirrors what happens when a user clicks the button in WebToEpub.
 */
export async function engineLoadMetadata(url: string): Promise<EngineBookInfo> {
  const win = await ensureIframe();
  if (!win.main) throw new Error('Engine not ready');
  try { win.main.resetUI(); } catch { /* ignore */ }
  (win as unknown as { parser?: unknown }).parser = undefined;
  setInput(win, 'startingUrlInput', url);
  await win.main.onLoadAndAnalyseButtonClick();
  await waitForParser(win);
  return engineGetBookInfo();
}

export interface EngineChapterContent {
  title: string;
  html: string;
}

/**
 * Fetch a single chapter through the engine, extract clean content,
 * and return sanitized HTML ready to render inline in our React reader.
 */
export async function engineFetchChapter(
  url: string,
  chapterTitle?: string
): Promise<EngineChapterContent> {
  const win = await ensureIframe();
  if (!win.parserFactory || !win.HttpClient) throw new Error('Engine not ready');

  let parser: EngineObject = null;
  try {
    parser = win.parserFactory.fetch?.(url);
  } catch {
    /* ignore */
  }
  if (!parser) parser = (win as EngineObject).parser;
  if (!parser) throw new Error('No parser found for chapter');

  let dom: Document | null = null;
  if (typeof parser.fetchChapter === 'function') {
    try {
      dom = await parser.fetchChapter(url);
    } catch (e) {
      throw new Error(`Failed to load chapter via parser: ${(e as Error).message}`);
    }
  } else {
    const xhr = await win.HttpClient.wrapFetch(url);
    dom = xhr.responseXML || null;
    if (!dom && xhr.responseText) {
      dom = new DOMParser().parseFromString(xhr.responseText, 'text/html');
    }
  }
  if (!dom) throw new Error('Failed to load chapter');

  let contentEl: Element | null = null;
  if (parser?.findContent) {
    try { contentEl = parser.findContent(dom); } catch { /* ignore */ }
  }
  if (!contentEl) {
    const GENERIC = [
      '#chr-content', '#chapter-content', '.chapter-content', '.chapter-c',
      '#chapterContent', '#article', 'div.txt', '#content', '.content-inner',
      'article',
    ];
    for (const sel of GENERIC) {
      const el = dom.querySelector(sel);
      if (el && (el.textContent || '').trim().length > 100) { contentEl = el; break; }
    }
  }
  if (!contentEl) contentEl = dom.body;


  // 3) Extract title from parser or dom.
  let title = chapterTitle || '';
  if (!title && parser?.findChapterTitle) {
    try {
      const t = parser.findChapterTitle(dom);
      if (t) title = (t instanceof Element ? t.textContent : String(t))?.trim() || '';
    } catch { /* ignore */ }
  }
  if (!title) title = dom.title || 'Chapter';

  // 4) Sanitize a clone so we don't mutate parser state.
  const clone = contentEl.cloneNode(true) as Element;
  try { parser?.removeUnwantedElementsFromContentElement?.(clone); } catch { /* ignore */ }
  clone
    .querySelectorAll(
      "script,style,iframe,object,embed,form,input,button,select,textarea,noscript,nav,header,footer,[class*='ad-'],[id*='ad-'],[class*='banner'],[class*='share']"
    )
    .forEach((el) => el.remove());
  // Remove inline event handlers and non-standard framework attributes.
  clone.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const isXmlNs = name === 'xmlns' || name.startsWith('xmlns:') || name === 'xml:lang' || name === 'xml:space';
      if (
        (name.includes(':') && !isXmlNs) ||
        name.startsWith('on') ||
        name.startsWith('x-') ||
        name.startsWith('v-') ||
        name.startsWith('@') ||
        name.startsWith(':')
      ) {
        el.removeAttribute(attr.name);
      }
    }
  });


  return { title, html: clone.innerHTML };
}

/** Tear down – mainly for tests. */
export function _resetEngine() {
  if (iframe) iframe.remove();
  iframe = null;
  readyPromise = null;
}

// ─────────────────────────────────────────────────────────────
// Library bridges — call the vendored HFLibrary / ArchiveLibrary
// / MegaLibrary classes directly and return plain data so the
// React UI never touches the WebToEpub popup DOM.
// ─────────────────────────────────────────────────────────────

export interface LibraryBook {
  id: string;
  title: string;
  author: string;
  description: string;
  coverUrl?: string;
  size?: number;
  chapters?: number;
  uploadedAt?: string;
  /** Opaque handle we pass back to library functions to trigger downloads. */
  handle: unknown;
  source: 'hf' | 'archive';
}

const MIN_COMMUNITY_BOOK_SIZE = 100 * 1024; // 100 KB minimum

// ── Community library (books this app uploads) ──────────────
/** New uploads go here (server HF_LIBRARY_REPO). */
const HF_COMMUNITY_REPO_ID = 'prasaduser/webtoepub-library';
/** All old books were migrated here; the old dataset is no longer read. */
const HF_COMMUNITY_REPOS = [HF_COMMUNITY_REPO_ID];

interface HFTreeEntry { type: string; path: string; size?: number }

/** Strip the website name and SEO tags that novel sites append to a book
 * title ("Read <Title> Novel Online For Free", "<Title> | NovelPing").
 * Mirrors the server's cleanBookTitle (fetcher.js) — only strips segments
 * that look like site/tag junk; a real subtitle and titles that merely
 * contain "Online" or "Library" are kept. Applied here so library files
 * saved from a polluted page title still display the book's own name. */
export function cleanBookTitle(raw: string): string {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!t) return t;
  const SITE_WORDS = /novel|read|online|librar|webnovel|wuxia|fanfic|manga|manhwa|manhua|book|fiction|free|stories|chapter/i;
  const BRANDS = new Set([
    'novelping', 'readallnovel', 'novelfull', 'novelbuddy', 'novelroll',
    'webnovelfree', 'readnovelfree', 'wuxiaworld', 'royalroad', 'scribblehub',
    'novelbin', 'novelhall', 'lightnovel', 'webnovel', 'readlightnovel',
    'novelupdates', 'novelgo', 'novelfire', 'novelcool', 'fanfiction',
    'wattpad', 'archiveofourown', 'ao3', 'novelonline', 'readnovel', 'freenovel',
    'lightnovelpub',
  ]);
  // A brand token: the word equals a known brand, or starts with one
  // (catches suffixed forms like "wuxiaworldeu", "lightnovel.to",
  // "readnoveleu", "novelcool.com", "ao3saver.com").
  const isBrandToken = (w: string) => {
    const c = String(w || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!c) return false;
    if (BRANDS.has(c)) return true;
    for (const b of BRANDS) if (c.length > b.length && c.startsWith(b)) return true;
    return false;
  };
  const isBrandWord = (w: string) => /^[A-Z][a-z]+[A-Z]/.test(w) || /^[a-z]+[A-Z]/.test(w);
  // URL-like leading token (for titles that are really a URL).
  const isUrlToken = (w: string) => {
    const lw = String(w || '').toLowerCase();
    return /^(https?|www|m|web|book|works?|story|com|org|net)$/.test(lw) || lw.includes('.');
  };
  for (let i = 0; i < 5; i++) {
    const before = t;
    // A title that is really a URL ("https m.webnovel.com book shadow-slave
    // <id>"): drop the leading URL tokens, keep the book slug words.
    if (/^https?\b/i.test(t)) {
      const words = t.split(/\s+/);
      let j = 0;
      while (j < words.length && isUrlToken(words[j])) j++;
      if (j > 0 && j < words.length) t = words.slice(j).join(' ');
    }
    // Leading site-brand word (e.g. "Readallnovel A Court Of Lost Stars").
    {
      const words = t.split(/\s+/);
      if (words.length > 1 && isBrandToken(words[0])) t = words.slice(1).join(' ');
    }
    // Leading "404" (an error-page title) and leading "Read " SEO prefix.
    t = t.replace(/^404\s+/i, '');
    t = t.replace(/^read\s+/i, '');
    // Trailing "table of contents" (a TOC page title used as the book title).
    t = t.replace(/\s+table\s+of\s+contents\s*$/i, '');
    // Trailing "read <word> novels at <brand>" — the WuxiaWorldEU /
    // ReadNovelEU title format ("... Read Wuxia Novels At Wuxiaworldeu").
    t = t.replace(/\s+read\s+\w+\s+novels?\s+at\s+\S+\s*$/i, '');
    // Trailing tag phrases at the very end.
    t = t.replace(/\s+novel\s+online(\s+for)?(\s+free)?\s*$/i, '');
    t = t.replace(/\s+online\s+(for\s+)?free\s*$/i, '');
    t = t.replace(/\s+read\s+online\s*$/i, '');
    t = t.replace(/\s+online\s+read\s*$/i, '');
    t = t.replace(/\s+free\s+online\s*$/i, '');
    t = t.replace(/\s+online\s*$/i, '');
    // Trailing URL fragment starting at https/http (mid-title URL junk).
    t = t.replace(/\s+https?\b.*$/i, '');
    // Trailing chapter-range tag from batch files ("... C1 574").
    t = t.replace(/\s+c\d+\s+\d+(\s+\d+)?\s*$/i, '');
    // Trailing "<brand> <long-number>" (a category tag + story id).
    {
      const words = t.split(/\s+/);
      const n = words.length;
      if (n > 2 && /^\d{5,}$/.test(words[n - 1]) && isBrandToken(words[n - 2])) {
        t = words.slice(0, -2).join(' ');
      }
    }
    // Trailing long numeric id on its own (a URL/story id artifact).
    t = t.replace(/\s+\d{5,}\s*$/, '');
    // Trailing "<brand> official" / "<brand> archive" (site attribution).
    {
      const words = t.split(/\s+/);
      const n = words.length;
      if (n > 2 && ['official', 'archive'].includes(words[n - 1].toLowerCase()) && isBrandToken(words[n - 2])) {
        t = words.slice(0, -2).join(' ');
      }
    }
    // Leading long numeric id on its own (a work/story id artifact).
    {
      const words = t.split(/\s+/);
      if (words.length > 1 && /^\d{5,}$/.test(words[0])) t = words.slice(1).join(' ');
    }
    // Trailing site-name segment after |, em/en dash, or hyphen — only when
    // the tail looks like a site/brand (short + site keyword, or a single
    // CamelCase brand word). A longer descriptive subtitle is kept.
    const m = t.match(/^(.*)[\s]*[|—–-]\s*([^|—–-]{1,40})$/);
    if (m) {
      const head = m[1].trim();
      const tail = m[2].trim();
      const tailWords = tail.split(/\s+/).length;
      if (head && tail && tailWords <= 4 && (SITE_WORDS.test(tail) || (tailWords === 1 && isBrandWord(tail)))) {
        t = head;
      }
    }
    // Trailing site-brand word (no separator left — e.g. a filename-derived
    // title), suffix-tolerant.
    {
      const words = t.split(/\s+/);
      if (words.length > 1 && isBrandToken(words[words.length - 1])) t = words.slice(0, -1).join(' ');
    }
    // Lone trailing status/tag words ("Novel", "Complete", "Read", "Free").
    // "Novel" is not stripped when it follows a/an/the — there it is part
    // of the title phrase ("... in a novel"), not a tag.
    {
      const words = t.split(/\s+/);
      const last = (words[words.length - 1] || '').toLowerCase();
      const prev = (words[words.length - 2] || '').toLowerCase();
      const isNovelAfterArticle = last === 'novel' && ['a', 'an', 'the'].includes(prev);
      if (words.length > 1 && ['novel', 'complete', 'read', 'free'].includes(last) && !isNovelAfterArticle) {
        t = words.slice(0, -1).join(' ');
      }
    }
    t = t.replace(/\s+/g, ' ').trim();
    if (!t) { t = before; break; }
    if (t === before) break;
  }
  return t;
}

function prettyTitleFromPath(path: string): string {
  const file = path.split('/').pop() || path;
  return cleanBookTitle(
    file
      .replace(/\.epub(\.txt)?$/i, '')
      .replace(/(-ch\d+)?-[a-z0-9]{6}$/i, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
    .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Untitled';
}

const treeBase = (repoId: string) =>
  `https://huggingface.co/api/datasets/${repoId}/tree/main/books?recursive=true&limit=1000`;

/** HF's tree API pages at 1000 entries; follow the `Link: rel="next"` cursor. */
async function fetchCommunityTree(repoId: string): Promise<HFTreeEntry[]> {
  try {
    const fast = await fetchCommunityTreeParallel(repoId);
    if (fast.length) return fast;
  } catch { /* fall back to sequential listing */ }
  const HF_TREE_BASE = treeBase(repoId);
  const all: HFTreeEntry[] = [];
  let url: string | null = HF_TREE_BASE;
  let pages = 0;

  // Direct fetch first — only it exposes the Link header needed for paging.
  while (url && pages < 50) {
    let response: Response;
    try {
      response = await withTimeout(url, { cache: 'no-store' }, 20_000);
    } catch {
      break;
    }
    if (!response.ok) break;
    const page = (await response.json()) as HFTreeEntry[];
    if (!Array.isArray(page)) break;
    all.push(...page);
    pages++;
    const link = response.headers.get('link') || '';
    const next = link.match(/<([^>]+)>;\s*rel="next"/);
    url = next && page.length > 0 ? next[1] : null;
  }

  if (all.length > 0) return all;
  return fetchCommunityTreeSequentialFallback(HF_TREE_BASE);
}

async function fetchTreePaged(startUrl: string): Promise<HFTreeEntry[]> {
  const out: HFTreeEntry[] = [];
  let url: string | null = startUrl;
  let pages = 0;
  while (url && pages < 50) {
    let response = await withTimeout(url, { cache: 'no-store' }, 20_000);
    for (let attempt = 1; response.status === 429 && attempt <= 3; attempt++) {
      await new Promise((r) => setTimeout(r, 1500 * attempt));
      response = await withTimeout(url, { cache: 'no-store' }, 20_000);
    }
    if (!response.ok) throw new Error(`HF ${response.status}`);
    const page = (await response.json()) as HFTreeEntry[];
    if (!Array.isArray(page)) break;
    out.push(...page);
    pages++;
    const next = (response.headers.get('link') || '').match(/<([^>]+)>;\s*rel="next"/);
    url = next && page.length > 0 ? next[1] : null;
  }
  return out;
}

/** Lists each date folder in parallel instead of ~14 sequential pages. */
async function fetchCommunityTreeParallel(repoId: string): Promise<HFTreeEntry[]> {
  const root = `https://huggingface.co/api/datasets/${repoId}/tree/main/books`;
  const top = await fetchTreePaged(`${root}?limit=1000`);
  const dirs = top.filter((e) => e.type === 'directory').map((e) => e.path);
  const files = top.filter((e) => e.type === 'file');
  const queue = [...dirs];
  const worker = async () => {
    while (queue.length) {
      const dir = queue.shift()!;
      const enc = dir.split('/').map(encodeURIComponent).join('/');
      files.push(...(await fetchTreePaged(`https://huggingface.co/api/datasets/${repoId}/tree/main/${enc}?recursive=true&limit=1000`)));
    }
  };
  // Use 6 workers (up from 4) to saturate the HF API faster.
  await Promise.all(Array.from({ length: Math.min(6, dirs.length) }, worker));
  return files;
}

async function fetchCommunityTreeSequentialFallback(HF_TREE_BASE: string): Promise<HFTreeEntry[]> {
  // Fallback: proxied single page (no headers available through proxies).
  const list = await fetchJsonWithProxyFallback<HFTreeEntry[]>(HF_TREE_BASE, 15_000);
  return Array.isArray(list) ? list : [];
}

// Listing ~6k files takes several sequential requests; reuse it for 5 minutes
// so reopening the Library is instant.
let communityCache: { at: number; books: Promise<LibraryBook[]> } | null = null;
const COMMUNITY_LS_KEY = 'community_library_v5';
const COMMUNITY_FRESH_MS = 5 * 60_000;
const COMMUNITY_STALE_MS = 7 * 24 * 3600_000;

let persistedMemo: { at: number; books: LibraryBook[] } | null = null;
function readPersisted(): { at: number; books: LibraryBook[] } | null {
  // Parsing + deduping ~57k paths is the slow part of first open; do it
  // once per saved copy, not on every prefetch/open/refresh check.
  if (persistedMemo && Date.now() - persistedMemo.at < COMMUNITY_STALE_MS) return persistedMemo;
  try {
    const raw = localStorage.getItem(COMMUNITY_LS_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (d && Array.isArray(d.f) && d.f.length && Date.now() - d.at < COMMUNITY_STALE_MS) {
      const list = (d.f as [string, number | null][]).map(([p, size]) => ({ type: 'file', path: p, size: size ?? undefined, repoId: d.repo || HF_COMMUNITY_REPO_ID }));
      persistedMemo = { at: d.at, books: buildCommunityBooks(list) };
      return persistedMemo;
    }
  } catch { /* ignore */ }
  return null;
}

function refreshCommunity(): Promise<LibraryBook[]> {
  const books = loadCommunity().then((b) => {
    const prev = readPersisted();
    if (!b.length) communityCache = null;
    else if (prev && b.length < prev.books.length * 0.9) {
      // Likely a partial listing (rate limit); keep the fuller saved list.
      communityCache = null;
      return prev.books;
    } else {
      try { // Paths + sizes only (~2 MB for 30k books) so it fits browser storage.
        const f = b.map((x) => [(x.handle as { epubPath: string }).epubPath, x.size ?? null]);
        const at = Date.now(); persistedMemo = { at, books: b }; localStorage.setItem(COMMUNITY_LS_KEY, JSON.stringify({ at, repo: HF_COMMUNITY_REPO_ID, f })); } catch { /* quota */ }
    }
    return b;
  }, (e) => { communityCache = null; throw e; });
  communityCache = { at: Date.now(), books };
  return books;
}

/** Search-panel matches from the server index: one tiny response instead
 *  of downloading the whole ~5 MB / 57k-book list on the phone, where any
 *  failure or timeout silently showed no library matches at all.
 *  Throws when the endpoint is unavailable so callers can fall back. */
export async function librarySearchCommunity(query: string): Promise<LibraryBook[]> {
  const base = getBackendUrl();
  if (!base) throw new Error('no backend');
  const r = await withTimeout(
    `${base}/api/library/search?q=${encodeURIComponent(query)}`, {}, 10_000,
  );
  if (!r.ok) throw new Error(`library search ${r.status}`);
  const d = (await r.json()) as {
    repo?: string;
    books?: { path: string; title: string; size?: number; chapters?: number; uploadedAt?: string }[];
  };
  if (!Array.isArray(d?.books)) throw new Error('library search: bad response');
  return d.books.map((b) => ({
    id: `${d.repo || HF_COMMUNITY_REPO_ID}:${b.path}`,
    title: b.title,
    author: '',
    description: '',
    size: b.size,
    chapters: b.chapters,
    uploadedAt: b.uploadedAt,
    handle: { epubPath: b.path, repoId: d.repo || HF_COMMUNITY_REPO_ID },
    source: 'hf' as const,
  }));
}

/** Instant from saved copy (refreshes in background); otherwise fetches. */
export function libraryGetCommunity(onUpdate?: (books: LibraryBook[]) => void): Promise<LibraryBook[]> {
  if (communityCache && Date.now() - communityCache.at < COMMUNITY_FRESH_MS) return communityCache.books;
  const saved = readPersisted();
  if (saved) {
    // Show the saved list now. Refresh in background only when it is
    // older than the fresh window — re-downloading/rebuilding 57k books
    // on every open was the first-open jank.
    if (Date.now() - saved.at >= COMMUNITY_FRESH_MS) {
      refreshCommunity().then((b) => { if (onUpdate && b.length) onUpdate(b); }).catch(() => {});
    }
    return Promise.resolve(saved.books);
  }
  return refreshCommunity();
}

/** Warm the cache while the user is idle so the Library tab opens instantly. */
export function prefetchCommunityLibrary(): void {
  // A copy saved within the hour is good enough until the Library is opened.
  const saved = readPersisted();
  if (saved && Date.now() - saved.at < 3600_000) return;
  libraryGetCommunity().catch(() => {});
}

async function fetchBackendLibrary(): Promise<(HFTreeEntry & { repoId: string })[]> {
  const base = getBackendUrl();
  if (!base) throw new Error('no backend');
  const controller = new AbortController();
  // 8 s to start answering, then 30 s for the list itself on a slow phone.
  let timer = window.setTimeout(() => controller.abort(), 8_000);
  try {
    const r = await fetch(`${base}/api/library`, { signal: controller.signal });
    if (!r.ok) throw new Error(`${r.status}`);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => controller.abort(), 30_000);
    const d = (await r.json()) as { repo: string; f: [string, number | null][] };
    if (!Array.isArray(d?.f) || !d.f.length) throw new Error('empty');
    return d.f.map(([path, size]) => ({
      type: 'file', path, size: size ?? undefined, repoId: d.repo || HF_COMMUNITY_REPO_ID,
    }));
  } finally {
    window.clearTimeout(timer);
  }
}

async function loadCommunity(): Promise<LibraryBook[]> {
  const list: (HFTreeEntry & { repoId: string })[] = [];

  // Our server sends the whole list in one compressed answer. Listing it from
  // Hugging Face takes a request per upload day and soon hits its rate limit,
  // so that is only the fallback when the server is asleep or down.
  try {
    list.push(...(await fetchBackendLibrary()));
  } catch {
    const results = await Promise.allSettled(HF_COMMUNITY_REPOS.map((r) => fetchCommunityTree(r)));
    results.forEach((res, i) => {
      if (res.status !== 'fulfilled') return;
      for (const e of res.value) list.push({ ...e, repoId: HF_COMMUNITY_REPOS[i] });
    });
  }

  return buildCommunityBooks(list);
}

function buildCommunityBooks(list: (HFTreeEntry & { repoId: string })[]): LibraryBook[] {
  if (list.length === 0) return [];
  // Remove files smaller than 100 KB (102,400 bytes)
  const valid = list.filter(
    (item) =>
      item.type === 'file' &&
      /\.epub(\.txt)?$/i.test(item.path) &&
      (item.size === undefined || item.size >= MIN_COMMUNITY_BOOK_SIZE)
  );

  const books: LibraryBook[] = valid
    .map((item) => {
      const dateMatch = item.path.match(/books\/(\d{4}-\d{2}-\d{2})\//);
      return {
        id: `${item.repoId}:${item.path}`,
        title: prettyTitleFromPath(item.path),
        author: '',
        description: '',
        size: item.size,
        chapters: chaptersFromLibraryPath(item.path),
        uploadedAt: dateMatch ? `${dateMatch[1]}T00:00:00Z` : undefined,
        handle: { epubPath: item.path, repoId: item.repoId },
        source: 'hf' as const,
      };
    });

  // Display one copy per title: the biggest / most-chapters one, however
  // old it is. Duplicates stay in storage; a newer small conversion must
  // never hide the complete copy (see libraryDedupe.ts).
  return dedupeLibraryBooks(books);
}


export async function libraryDownloadHF(
  handle: unknown,
  onProgress?: (pct: number) => void
): Promise<Blob> {
  const { epubPath, repoId } = handle as { epubPath: string; repoId: string };
  const url = makeHfFileUrl(repoId || HF_OLD_REPO_ID, epubPath);

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 60_000);
  let response: Response;
  try {
    response = await fetch(url, { cache: 'no-store', signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
  if (!response.ok) throw new Error(`Failed to download book: ${response.status}`);

  // base64-encoded txt files — no streaming needed
  if (epubPath.toLowerCase().endsWith('.txt')) {
    return base64ToBlob(await response.text(), 'application/epub+zip');
  }

  // Stream with progress reporting
  const contentLength = response.headers.get('content-length');
  const total = contentLength ? parseInt(contentLength, 10) : 0;

  if (!total || !response.body || !onProgress) {
    // No Content-Length or no progress handler — just return blob directly
    return await response.blob();
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  onProgress(0);
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.length;
      onProgress(Math.min(Math.round((received / total) * 100), 99));
    }
  }
  onProgress(100);

  // Concatenate all chunks into a single Blob
  const totalLen = chunks.reduce((s, c) => s + c.length, 0);
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length; }
  return new Blob([merged], { type: 'application/epub+zip' });
}

// ── Archive.org ────────────────────────────────────────────
const ARCHIVE_XML = 'https://archive.org/download/offtllnls/offtllnls_files.xml';
const ARCHIVE_DL_BASE = 'https://archive.org/download/offtllnls/';
let archiveCache: LibraryBook[] | null = null;

export async function libraryGetArchive(): Promise<LibraryBook[]> {
  if (archiveCache) return archiveCache;
  const xmlText = await fetchTextWithProxyFallback(ARCHIVE_XML, 20_000);
  const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
  if (doc.querySelector('parsererror')) throw new Error('Archive.org XML unavailable');
  const books: LibraryBook[] = [];
  const fileNodes = doc.getElementsByTagName('file');
  for (let i = 0; i < fileNodes.length; i++) {
    const node = fileNodes[i];
    const fmt = node.getElementsByTagName('format')[0];
    if (!fmt || fmt.textContent !== 'EPUB') continue;
    const nameAttr = node.getAttribute('name');
    if (!nameAttr) continue;
    const parts = nameAttr.split('/');
    if (parts.length < 2) continue;
    const folder = parts[0];
    const fileName = parts.slice(1).join('/');
    const sizeNode = node.getElementsByTagName('size')[0];
    const size = sizeNode ? parseInt(sizeNode.textContent || '0', 10) : 0;
    const url = ARCHIVE_DL_BASE + encodeURIComponent(folder) + '/' + encodeURIComponent(fileName);
    books.push({
      id: nameAttr,
      title: fileName.replace(/\.epub$/i, ''),
      author: folder,
      description: '',
      size,
      handle: { url },
      source: 'archive',
    });
  }
  books.sort((a, b) => a.title.localeCompare(b.title));
  archiveCache = books;
  return books;
}

export async function libraryDownloadArchive(handle: unknown): Promise<Blob> {
  const { url } = handle as { url: string };
  try {
    const direct = await withTimeout(url, { cache: 'no-store' }, 25_000);
    if (direct.ok) return await direct.blob();
  } catch {
    /* try proxy below */
  }
  const text = await fetchTextWithProxyFallback(url, 25_000);
  return new Blob([text], { type: 'application/epub+zip' });
}

export async function libraryGetMyDownloads(): Promise<LibraryBook[]> {
  const recent = await getRecentDownloads();
  return recent.map((r) => ({
    id: r.id,
    title: r.title,
    author: r.author || 'Local Conversion',
    description: 'Saved local conversion (available when you close and come back)',
    size: r.size,
    uploadedAt: new Date(r.createdAt).toISOString(),
    handle: { url: r.downloadUrl },
    source: 'hf' as const,
  }));
}
