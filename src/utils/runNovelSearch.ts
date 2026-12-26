// One live search over every source: our server's catalogue searches and the
// browser engine, merged, de-duplicated and ranked while answers come in.
import { isBackendEnabled, searchAllServerSites, type NoveliSearchResult } from './backend';
import { directUrl, rankNovels, resultKey, type NovelResult } from './novelSearch';
import { SERVER_SEARCHES } from './serverSearches';
import { cancelSearch, engineSearch, type EngineSearchResult } from './webtoepub/bridge';

export interface NovelSearchState {
  results: EngineSearchResult[];
  /** Nothing fits exactly; these share only some of the words. */
  closest: boolean;
  done: number;
  total: number;
  status: string;
}

const UPDATE_EVERY_MS = 200;

type ServerResult = NoveliSearchResult & { hasContent?: boolean | null; site?: string };

const fromServer = (site: string, n: ServerResult): EngineSearchResult => ({
  title: n.title,
  url: n.url,
  source: n.site || site, // one saved list covers many sites
  author: n.author,
  snippet: [
    n.author,
    n.chapters ? `${n.chapters} chapters` : '',
    // Most lncrawl novels list chapters that were never fetched.
    n.hasContent === false ? 'no chapters fetched yet' : '',
    n.source,
  ].filter(Boolean).join(' · '),
});

/** Older servers have no combined search: ask site by site, a few at a time. */
async function searchServerSitesOneByOne(
  query: string,
  onSite: (site: string, results: ServerResult[], done: number, total: number) => void,
  signal: AbortSignal,
) {
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (!signal.aborted && next < SERVER_SEARCHES.length) {
      const { domain, search } = SERVER_SEARCHES[next++];
      const results = await search(query, 10).catch(() => []);
      if (!signal.aborted) onSite(domain, results, ++done, SERVER_SEARCHES.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
}

/**
 * Search everything. `onUpdate` gets the ranked list as it grows. Resolves when
 * every source has answered or given up; rejects only when nothing could be
 * searched at all. Aborting `signal` stops both halves.
 */
export async function runNovelSearch(
  query: string,
  onUpdate: (state: NovelSearchState) => void,
  signal: AbortSignal,
): Promise<void> {
  const found = new Map<string, EngineSearchResult & NovelResult>();
  const server = { done: 0, total: 0 };
  const engine = { done: 0, total: 0 };
  let status = '';
  let timer = 0;

  const publish = (final: boolean) => {
    window.clearTimeout(timer);
    timer = 0;
    if (signal.aborted) return;
    const { results, closest } = rankNovels([...found.values()], query);
    onUpdate({
      // Near misses would only flicker while better answers are on the way.
      results: closest && !final ? [] : results,
      closest: closest && final,
      done: server.done + engine.done,
      total: server.total + engine.total,
      status,
    });
  };
  const changed = () => { timer ||= window.setTimeout(() => publish(false), UPDATE_EVERY_MS); };
  const add = (list: EngineSearchResult[]) => {
    for (const r of list) {
      const url = directUrl(r.url);
      const key = resultKey(url);
      if (!found.has(key)) found.set(key, { ...r, url });
    }
  };
  const onServerSite = (site: string, results: ServerResult[], done: number, total: number) => {
    Object.assign(server, { done, total });
    if (site) status = `${site}: found ${results.length}`;
    add(results.map(r => fromServer(site, r)));
    changed();
  };

  signal.addEventListener('abort', cancelSearch, { once: true });
  const halves = [
    engineSearch(query, add, (site, note, progress) => {
      if (progress) Object.assign(engine, { done: progress.done, total: progress.total });
      status = `${site}: ${note}`;
      changed();
    }),
  ] as Promise<unknown>[];
  if (isBackendEnabled()) {
    halves.push(searchAllServerSites(query, onServerSite, signal)
      .catch((e) => {
        if (signal.aborted) throw e;
        return searchServerSitesOneByOne(query, onServerSite, signal);
      }));
  }
  const outcomes = await Promise.allSettled(halves);
  signal.removeEventListener('abort', cancelSearch);
  publish(true);
  const failed = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
  if (!signal.aborted && failed.length === halves.length) throw failed[0].reason;
}
