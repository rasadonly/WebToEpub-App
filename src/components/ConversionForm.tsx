import { useState, useEffect, useRef, useMemo, lazy, Suspense } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { SUPPORTED_SITES, getSiteConfig, extractDomain } from '@/utils/siteConfigs';
import { NovelSite, EpubMetadata } from '@/types';
import { BookOpen, Globe, Settings, Hash, Type, List, Search, Sparkles, ArrowRight, ExternalLink, X, BookOpenCheck, MoreVertical, Library as LibraryIcon, BookMarked, Download, MessagesSquare, Wand2, AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { engineSearch, cancelSearch, engineLoadMetadata, EngineSearchResult } from '@/utils/webtoepub/bridge';
import LibrarySuggestion from './LibrarySuggestion';
import { normalizeBookSearch } from '@/utils/librarySearch';
import { backendToc, hostNeedsHeroku, isBackendEnabled, searchLncrawlBooks, searchNoveliBooks, searchLightNovelToBooks, searchNovelRollBooks, searchNovelPingBooks, searchReadNovelEuBooks, searchWuxiadreamsBooks, searchMubooksBooks, searchReadNovelBooks, searchNoBadNovelBooks, searchMvlempyrBooks, searchAlphapolisBooks, searchAsianovelBooks, searchLiteroticaBooks, searchDasuitlBooks, searchXiaxueNovelsBooks, searchNovelbuddyBooks, searchNovelphoenixBooks, searchTruyenfullBooks, searchSkynovelsBooks, searchChireadsBooks, searchNovelFranceBooks, searchXperimentalhamidBooks, searchPsychficBooks, searchSiyeBooks, searchMidnightwhispersBooks, searchMttBooks, searchNarutoficBooks, searchWalkingtheplankBooks, searchWhoficBooks, searchGluttonyfictionBooks, searchLumosBooks, searchMediaminerBooks, searchAlthistoryBooks, searchPmdfanfictionBooks, searchTouchfluffytailBooks, searchTrekfanfictionBooks, searchFictionalleyBooks, searchStoriesofardaBooks, searchReadonlymindBooks, searchAdultfanfictionBooks, searchMasseffect2Books } from '@/utils/backend';
import { LiveStats } from '@/components/LiveStats';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';

// Lazy load modals so heavy dependencies (epubjs, supabase) aren't in the initial bundle
const AdminPanel = lazy(() => import('./AdminPanel').then(m => ({ default: m.AdminPanel })));
const SupportedSites = lazy(() => import('./SupportedSites').then(m => ({ default: m.SupportedSites })));
const LiveReaderModal = lazy(() => import('./LiveReaderModal').then(m => ({ default: m.LiveReaderModal })));
const LibraryModal = lazy(() => import('./LibraryModal').then(m => ({ default: m.LibraryModal })));
const EpubReaderModal = lazy(() => import('./EpubReaderModal').then(m => ({ default: m.EpubReaderModal })));
const ForumModal = lazy(() => import('./ForumModal').then(m => ({ default: m.ForumModal })));



interface ConversionFormProps {
  onSubmit: (data: ConversionFormData) => void;
  isConverting: boolean;
  hasFetchedChapters?: boolean;
}

export interface ConversionFormData {
  tocUrl: string;
  tocSelector: string;
  contentSelector: string;
  metadata: EpubMetadata;
  chapterRange: {
    start: number;
    end: number;
    useAll: boolean;
  };
  fontFamily: string;
  includeIndex: boolean;
  editableUrls: boolean;
}

export default function ConversionForm({ onSubmit, isConverting, hasFetchedChapters }: ConversionFormProps) {
  const { toast } = useToast();

  // Listen for modal-open events dispatched by the NavBar
  useEffect(() => {
    const h = (e: Event) => {
      const name = (e as CustomEvent).detail;
      if (name === 'supported-sites') setSupportedOpen(true);
      else if (name === 'library') setLibraryOpen(true);
      else if (name === 'forum') setForumOpen(true);
      else if (name === 'epub-reader') setEpubReaderOpen(true);
      else if (name === 'admin') setAdminOpen(true);
      else if (name === 'live-reader') openLiveReader(undefined);
    };
    window.addEventListener('open-modal', h);
    return () => window.removeEventListener('open-modal', h);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [tocUrl, setTocUrl] = useState('');
  const [tocSelector, setTocSelector] = useState('');
  const [contentSelector, setContentSelector] = useState('');
  const [selectedSite, setSelectedSite] = useState<string>('');
  const [metadata, setMetadata] = useState<EpubMetadata>({
    title: '',
    author: 'Unknown Author',
    language: 'en',
    description: ''
  });
  const [chapterRange, setChapterRange] = useState({
    start: 1,
    end: 999,
    useAll: true
  });
  // Raw text of the range boxes so backspace can empty them while typing.
  const [rangeText, setRangeText] = useState({ start: '1', end: '999' });
  const [fontFamily, setFontFamily] = useState('Georgia');
  const [includeIndex, setIncludeIndex] = useState(false);
  const [editableUrls, setEditableUrls] = useState(false);

  // Search state (when the user types a query instead of a URL)
  const [searchResults, setSearchResults] = useState<EngineSearchResult[]>([]);
  const [searchStatus, setSearchStatus] = useState<string>('');
  const [isSearching, setIsSearching] = useState(false);
  const [searchProgress, setSearchProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [lastQuery, setLastQuery] = useState('');
  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('epub-recent-searches');
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });


  // Live Reader state
  const [liveReaderOpen, setLiveReaderOpen] = useState(false);
  const [liveReaderUrl, setLiveReaderUrl] = useState<string | undefined>(undefined);
  const openLiveReader = (u?: string) => {
    setLiveReaderUrl(u && u.trim() ? u.trim() : undefined);
    setLiveReaderOpen(true);
  };

  // Menu-controlled dialogs
  const [supportedOpen, setSupportedOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [epubReaderOpen, setEpubReaderOpen] = useState(false);
  const [forumOpen, setForumOpen] = useState(false);

  // "Load & Analyse" state — auto-fetches book metadata like WebToEpub
  const [isAnalysing, setIsAnalysing] = useState(false);
  // Persistent flag for lncrawl books with no fetched chapters. The toast
  // warning for these vanishes after ~5s and never re-fires on Refetch,
  // so the banner below is the warning that stays until the URL changes.
  const [lncrawlNoContent, setLncrawlNoContent] = useState(false);
  // Remembers what auto-fill wrote, so we never clobber a value the user typed.
  const autoFilledRef = useRef<Partial<EpubMetadata>>({});
  const analysedUrlRef = useRef<string>('');
  // Prevents auto-start if we just successfully analysed this exact URL.
  const autoStartedUrlRef = useRef<string>('');

  const isUrlLike = (s: string) => /^https?:\/\//i.test(s.trim());

  /** Sites whose support was removed: pasted links get a notice instead of a fetch. */
  const removedSiteFor = (s: string): string | null => {
    try {
      const host = new URL(s.trim()).hostname.toLowerCase();
      if (/(^|\.)wtr-lab\.com$/.test(host)) return 'WTR-LAB';
      if (/(^|\.)ranobes\.(top|net)$/.test(host)) return 'Ranobes';
      return null;
    } catch { return null; }
  };
  const removedSiteToast = (name: string) => toast({
    title: `${name} support removed`,
    description: `Sadly, support for ${name} has been removed due to technical reasons.`,
  });

  /** Drops tracking params (utm_*, ref, fbclid…) that break some parsers. */
  const cleanUrl = (raw: string) => {
    try {
      const u = new URL(raw.trim());
      [...u.searchParams.keys()].forEach(k => {
        if (/^(utm_|fbclid|gclid|ref|source|share)/i.test(k)) u.searchParams.delete(k);
      });
      return u.href.replace(/\?$/, '');
    } catch {
      return raw.trim();
    }
  };

  /** Fills a metadata field only when it's empty or still holds an auto value. */
  const mergeAuto = (info: Partial<EpubMetadata>) => {
    setMetadata(prev => {
      const next = { ...prev };
      (Object.keys(info) as (keyof EpubMetadata)[]).forEach(key => {
        const value = info[key];
        if (!value) return;
        const current = prev[key];
        // 'Unknown Author' is the default placeholder, not a user edit,
        // so a real author from the server/parser must replace it.
        if (!current || current === autoFilledRef.current[key] || current === 'Unknown Author') {
          (next[key] as string) = value as string;
          (autoFilledRef.current[key] as string) = value as string;
        }
      });
      return next;
    });
  };

  const analyse = async (rawUrl: string, silent: boolean) => {
    const url = cleanUrl(rawUrl);
    if (!url || !isUrlLike(url)) {
      if (!silent) {
        toast({
          title: 'Enter a URL first',
          description: 'Paste the novel\'s table-of-contents URL to load its metadata.',
          variant: 'destructive',
        });
      }
      return;
    }
    const removedSite = removedSiteFor(url);
    if (removedSite) {
      removedSiteToast(removedSite);
      return;
    }
    setIsAnalysing(true);
    setLncrawlNoContent(false);
    try {
      // NovGo's and Lncrawl's analysis already fetches the entire TOC.
      // Reuse the server result for the following chapter fetch instead
      // of loading both engines. The server meta (title/author/cover)
      // is the reliable source here — the browser parser's metadata
      // for these SPA/API sites is flaky.
      let info;
      const host = new URL(url).hostname;
      const useServerToc =
        isBackendEnabled() &&
        (/(^|\.)novgo\.(net|com|org)$/i.test(host) ||
          host === 'lncrawl.bitanon.dev' ||
          host.endsWith('.lncrawl.bitanon.dev') ||
          host === 'noveli.to' ||
          host.endsWith('.noveli.to') ||
          host === 'lightnovel.to' ||
          host.endsWith('.lightnovel.to') ||
          host === 'readallnovel.online' ||
          host.endsWith('.readallnovel.online') ||
          host === 'novelroll.com' ||
          host.endsWith('.novelroll.com') ||
          host === 'novelping.com' ||
          host.endsWith('.novelping.com'));
      if (useServerToc) {
        try {
          const result = await backendToc(url, getSiteConfig(url)?.tocSelector || tocSelector);
          if (!result.chapters.length) throw new Error('No chapters found');
          info = {
            ...result.meta,
            title: result.meta.title || extractTitleFromUrl(url),
            coverUrl: result.meta.coverUrl || result.meta.cover || '',
          };
        } catch {
          info = await engineLoadMetadata(url);
        }
      } else {
        info = await engineLoadMetadata(url);
      }
      if (silent && analysedUrlRef.current !== url) return;
      mergeAuto({
        title: info.title || '',
        author: info.author && info.author !== '<unknown>' ? info.author : '',
        language: info.language || 'en',
        description: info.description || '',
        fileName: info.fileName || '',
        coverUrl: info.coverUrl || '',
      });
      // Most lncrawl catalogue novels list chapters that were never
      // fetched — the chapter list exists but there is no readable
      // content. Warn clearly instead of letting the user convert
      // an empty book.
      const lncrawlNoContent =
        (host === 'lncrawl.bitanon.dev' || host.endsWith('.lncrawl.bitanon.dev')) &&
        (info as Record<string, unknown>).hasContent === false;
      if (lncrawlNoContent) {
        // Keep the warning visible as a banner too: the toast above
        // auto-dismisses after ~5s and analyse() does not re-run on
        // Fetch/Refetch, so without this the user can miss it entirely.
        setLncrawlNoContent(true);
        toast({
          title: 'No chapters fetched yet on lncrawl',
          description:
            'This novel lists chapters, but none of them have been fetched on lncrawl.bitanon.dev yet, so there is nothing to convert. Open it there and fetch the chapters first, then try again.',
          variant: 'destructive',
        });
      } else if (!silent) {
        toast({
          title: 'Metadata loaded',
          description: info.title ? `Detected: ${info.title}` : 'Fields populated from the page.',
        });
      }
    } catch (err) {
      // Fall back to the slug in the URL so the title box is never empty.
      const slugTitle = extractTitleFromUrl(url);
      if (slugTitle) mergeAuto({ title: slugTitle });
      if (!silent) {
        toast({
          title: 'Load & Analyse failed',
          description: err instanceof Error ? err.message : 'Could not fetch metadata for this URL.',
          variant: 'destructive',
        });
      }
    } finally {
      setIsAnalysing(false);
    }
  };

  const handleLoadAnalyse = () => analyse(tocUrl, false);

  // Auto-grab the book title (and the rest of the metadata) as soon as a valid
  // link is pasted or typed — populates form fields without auto-submitting.
  useEffect(() => {
    const url = cleanUrl(tocUrl);
    if (!isUrlLike(url) || url === analysedUrlRef.current || hasFetchedChapters) return;
    const timer = window.setTimeout(() => {
      analysedUrlRef.current = url;
      // Instant slug-based guess, then the real title once the engine answers.
      const slugTitle = extractTitleFromUrl(url);
      if (slugTitle) mergeAuto({ title: slugTitle });
      void analyse(url, true).then(() => {
        // Removed-site links stop here: the notice above already fired, never auto-start them.
        if (removedSiteFor(url)) return;
        // Book details are in — start loading chapters automatically (once per link).
        if (autoStartedUrlRef.current === url || analysedUrlRef.current !== url) return;
        autoStartedUrlRef.current = url;
        window.setTimeout(() => submitRef.current(), 50);
      });
    }, 600);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tocUrl, hasFetchedChapters]);



  /** Normalise a string for fuzzy comparison. */
  const norm = normalizeBookSearch;

  /** Score a search result against the query (higher = more relevant). */
  const scoreResult = (r: EngineSearchResult, query: string): number => {
    const q = norm(query);
    if (!q) return -100;
    const words = q.split(' ').filter(w => w.length > 1);
    const title = norm(r.title);
    const snippet = norm(r.snippet || '');
    const url = norm(r.url || '');
    let score = 0;

    if (title === q) score += 120;
    else if (title.startsWith(q)) score += 70;
    else if (title.includes(q)) score += 45;

    const matchedInTitle = words.filter(w => title.includes(w));
    score += matchedInTitle.length * 10;
    // All query words present in the title is a strong signal
    if (words.length > 0 && matchedInTitle.length === words.length) score += 25;
    // Prefer tight titles over long ones stuffed with extra words
    const titleWords = title.split(' ').filter(Boolean).length;
    if (titleWords > 0) score += Math.max(0, 12 - Math.abs(titleWords - words.length) * 2);

    score += words.filter(w => snippet.includes(w)).length * 3;
    score += words.filter(w => url.includes(w)).length * 2;

    if (r.snippet) score += 2;
    // Penalise if nothing matched at all
    if (matchedInTitle.length === 0 && !snippet.includes(q)) score -= 50;
    return score;
  };

  const rankResults = (list: EngineSearchResult[], query: string) =>
    list
      .map(r => ({ r, s: scoreResult(r, query) }))
      .filter(({ s }) => s > -10)
      .sort((a, b) => b.s - a.s)
      .map(({ r }) => r);

  const pushRecentSearch = (q: string) => {
    const next = [q, ...recentSearches.filter(x => x.toLowerCase() !== q.toLowerCase())].slice(0, 6);
    setRecentSearches(next);
    try { localStorage.setItem('epub-recent-searches', JSON.stringify(next)); } catch { /* ignore */ }
  };

  const runSearch = async (query: string) => {
    setIsSearching(true);
    setSearchResults([]);
    setSourceFilter('all');
    setSearchProgress({ done: 0, total: 0 });
    setSearchStatus('Searching supported sites…');
    setLastQuery(query);
    pushRecentSearch(query);
    const currentQuery = query;
    try {
      const seen = new Set<string>();
      const mergeLncrawl = (items: { title: string; url: string; chapters: number; author: string; source: string; hasContent?: boolean | null }[]) => {
        if (!items.length) return;
        const mapped: EngineSearchResult[] = items.map((n) => ({
          title: n.title,
          url: n.url,
          source: 'lncrawl.bitanon.dev',
          snippet: [
            n.author,
            n.chapters ? `${n.chapters} chapters` : '',
            // Most catalogue novels list chapters that were never fetched;
            // flag the bare listings so the user can tell them apart from
            // novels that actually have readable chapters.
            n.hasContent === false ? 'no chapters fetched yet' : '',
            n.source,
          ]
            .filter(Boolean)
            .join(' · '),
        }));
        setSearchResults(prev => {
          const merged = [...prev];
          for (const r of mapped) {
            if (!seen.has(r.url)) {
              seen.add(r.url);
              merged.push(r);
            }
          }
          return rankResults(merged, currentQuery);
        });
      };
      // Lncrawl catalogue search (existing novels only) runs alongside
      // the engine search; a failure here must not break the main search.
      const lncrawlPromise = isBackendEnabled()
        ? searchLncrawlBooks(query, 10).then(mergeLncrawl).catch(() => {})
        : Promise.resolve();
      // Noveli.to catalogue search runs alongside too; same guarantee.
      const mergeNoveli = (items: { title: string; url: string; chapters: number; author: string; source: string }[]) => {
        if (!items.length) return;
        const mapped: EngineSearchResult[] = items.map((n) => ({
          title: n.title,
          url: n.url,
          source: 'noveli.to',
          snippet: [
            n.author,
            n.chapters ? `${n.chapters} chapters` : '',
            n.source,
          ]
            .filter(Boolean)
            .join(' · '),
        }));
        setSearchResults(prev => {
          const merged = [...prev];
          for (const r of mapped) {
            if (!seen.has(r.url)) {
              seen.add(r.url);
              merged.push(r);
            }
          }
          return rankResults(merged, currentQuery);
        });
      };
      const noveliPromise = isBackendEnabled()
        ? searchNoveliBooks(query, 10).then(mergeNoveli).catch(() => {})
        : Promise.resolve();
      // LightNovel.to catalogue search runs alongside too; same guarantee.
      const mergeLightNovelTo = (items: { title: string; url: string; chapters: number; author: string; source: string }[]) => {
        if (!items.length) return;
        const mapped: EngineSearchResult[] = items.map((n) => ({
          title: n.title,
          url: n.url,
          source: 'lightnovel.to',
          snippet: [
            n.author,
            n.chapters ? `${n.chapters} chapters` : '',
            n.source,
          ]
            .filter(Boolean)
            .join(' · '),
        }));
        setSearchResults(prev => {
          const merged = [...prev];
          for (const r of mapped) {
            if (!seen.has(r.url)) {
              seen.add(r.url);
              merged.push(r);
            }
          }
          return rankResults(merged, currentQuery);
        });
      };
      const lightNovelToPromise = isBackendEnabled()
        ? searchLightNovelToBooks(query, 10).then(mergeLightNovelTo).catch(() => {})
        : Promise.resolve();
      // NovelRoll and NovelPing catalogue searches run
      // alongside too; same guarantee.
      const makeMerge = (source: string) => (items: { title: string; url: string; chapters: number; author: string; source: string }[]) => {
        if (!items.length) return;
        const mapped: EngineSearchResult[] = items.map((n) => ({
          title: n.title,
          url: n.url,
          source,
          snippet: [
            n.author,
            n.chapters ? `${n.chapters} chapters` : '',
            n.source,
          ]
            .filter(Boolean)
            .join(' · '),
        }));
        setSearchResults(prev => {
          const merged = [...prev];
          for (const r of mapped) {
            if (!seen.has(r.url)) {
              seen.add(r.url);
              merged.push(r);
            }
          }
          return rankResults(merged, currentQuery);
        });
      };
      const novelRollPromise = isBackendEnabled()
        ? searchNovelRollBooks(query, 10).then(makeMerge('novelroll.com')).catch(() => {})
        : Promise.resolve();
      const novelPingPromise = isBackendEnabled()
        ? searchNovelPingBooks(query, 10).then(makeMerge('novelping.com')).catch(() => {})
        : Promise.resolve();
      const readNovelEuPromise = isBackendEnabled()
        ? searchReadNovelEuBooks(query, 10).then(makeMerge('readnovel.eu')).catch(() => {})
        : Promise.resolve();
      const wuxiadreamsPromise = isBackendEnabled()
        ? searchWuxiadreamsBooks(query, 10).then(makeMerge('wuxiadreams.com')).catch(() => {})
        : Promise.resolve();
      const mubooksPromise = isBackendEnabled()
        ? searchMubooksBooks(query, 10).then(makeMerge('mubooks.com')).catch(() => {})
        : Promise.resolve();
      const readNovelPromise = isBackendEnabled()
        ? searchReadNovelBooks(query, 10).then(makeMerge('read-novel.com')).catch(() => {})
        : Promise.resolve();
      const nobadnovelPromise = isBackendEnabled()
        ? searchNoBadNovelBooks(query, 10).then(makeMerge('nobadnovel.com')).catch(() => {})
        : Promise.resolve();
      const mvlempyrPromise = isBackendEnabled()
        ? searchMvlempyrBooks(query, 10).then(makeMerge('mvlempyr.io')).catch(() => {})
        : Promise.resolve();
      // Alphapolis catalogue search runs alongside too; same guarantee.
      const alphapolisPromise = isBackendEnabled()
        ? searchAlphapolisBooks(query, 10).then(makeMerge('alphapolis.co.jp')).catch(() => {})
        : Promise.resolve();
      // The four newly verified sites run alongside too; same guarantee.
      const asianovelPromise = isBackendEnabled()
        ? searchAsianovelBooks(query, 10).then(makeMerge('asianovel.net')).catch(() => {})
        : Promise.resolve();
      const literoticaPromise = isBackendEnabled()
        ? searchLiteroticaBooks(query, 10).then(makeMerge('literotica.com')).catch(() => {})
        : Promise.resolve();
      const dasuitlPromise = isBackendEnabled()
        ? searchDasuitlBooks(query, 10).then(makeMerge('dasuitl.com')).catch(() => {})
        : Promise.resolve();
      const xiaxueNovelsPromise = isBackendEnabled()
        ? searchXiaxueNovelsBooks(query, 10).then(makeMerge('xiaxuenovels.xyz')).catch(() => {})
        : Promise.resolve();
      const novelbuddyPromise = isBackendEnabled()
        ? searchNovelbuddyBooks(query, 10).then(makeMerge('novelbuddy.me')).catch(() => {})
        : Promise.resolve();
      const novelphoenixPromise = isBackendEnabled()
        ? searchNovelphoenixBooks(query, 10).then(makeMerge('novelphoenix.com')).catch(() => {})
        : Promise.resolve();
      const truyenfullPromise = isBackendEnabled()
        ? searchTruyenfullBooks(query, 10).then(makeMerge('truyenfull.live')).catch(() => {})
        : Promise.resolve();
      const skynovelsPromise = isBackendEnabled()
        ? searchSkynovelsBooks(query, 10).then(makeMerge('skynovels.net')).catch(() => {})
        : Promise.resolve();
      const chireadsPromise = isBackendEnabled()
        ? searchChireadsBooks(query, 10).then(makeMerge('chireads.com')).catch(() => {})
        : Promise.resolve();
      const novelfrancePromise = isBackendEnabled()
        ? searchNovelFranceBooks(query, 10).then(makeMerge('novelfrance.fr')).catch(() => {})
        : Promise.resolve();
      const xperimentalhamidPromise = isBackendEnabled()
        ? searchXperimentalhamidBooks(query, 10).then(makeMerge('xperimentalhamid.com')).catch(() => {})
        : Promise.resolve();
      // The 19 wpd.my sites run alongside too; same guarantee.
      const psychficPromise = isBackendEnabled()
        ? searchPsychficBooks(query, 10).then(makeMerge('psychfic.com')).catch(() => {})
        : Promise.resolve();
      const siyePromise = isBackendEnabled()
        ? searchSiyeBooks(query, 10).then(makeMerge('siye.co.uk')).catch(() => {})
        : Promise.resolve();
      const midnightwhispersPromise = isBackendEnabled()
        ? searchMidnightwhispersBooks(query, 10).then(makeMerge('midnightwhispers.net')).catch(() => {})
        : Promise.resolve();
      const mttPromise = isBackendEnabled()
        ? searchMttBooks(query, 10).then(makeMerge('mtt.just-once.net')).catch(() => {})
        : Promise.resolve();
      const narutoficPromise = isBackendEnabled()
        ? searchNarutoficBooks(query, 10).then(makeMerge('narutofic.org')).catch(() => {})
        : Promise.resolve();
      const walkingtheplankPromise = isBackendEnabled()
        ? searchWalkingtheplankBooks(query, 10).then(makeMerge('walkingtheplank.org')).catch(() => {})
        : Promise.resolve();
      const whoficPromise = isBackendEnabled()
        ? searchWhoficBooks(query, 10).then(makeMerge('whofic.com')).catch(() => {})
        : Promise.resolve();
      const gluttonyfictionPromise = isBackendEnabled()
        ? searchGluttonyfictionBooks(query, 10).then(makeMerge('gluttonyfiction.com')).catch(() => {})
        : Promise.resolve();
      const lumosPromise = isBackendEnabled()
        ? searchLumosBooks(query, 10).then(makeMerge('lumos.sycophanthex.com')).catch(() => {})
        : Promise.resolve();
      const mediaminerPromise = isBackendEnabled()
        ? searchMediaminerBooks(query, 10).then(makeMerge('mediaminer.org')).catch(() => {})
        : Promise.resolve();
      const althistoryPromise = isBackendEnabled()
        ? searchAlthistoryBooks(query, 10).then(makeMerge('althistory.com')).catch(() => {})
        : Promise.resolve();
      const pmdfanfictionPromise = isBackendEnabled()
        ? searchPmdfanfictionBooks(query, 10).then(makeMerge('pmdfanfiction.com')).catch(() => {})
        : Promise.resolve();
      const touchfluffytailPromise = isBackendEnabled()
        ? searchTouchfluffytailBooks(query, 10).then(makeMerge('touchfluffytail.org')).catch(() => {})
        : Promise.resolve();
      const trekfanfictionPromise = isBackendEnabled()
        ? searchTrekfanfictionBooks(query, 10).then(makeMerge('trekfanfiction.net')).catch(() => {})
        : Promise.resolve();
      const fictionalleyPromise = isBackendEnabled()
        ? searchFictionalleyBooks(query, 10).then(makeMerge('fictionalley-archive.org')).catch(() => {})
        : Promise.resolve();
      const storiesofardaPromise = isBackendEnabled()
        ? searchStoriesofardaBooks(query, 10).then(makeMerge('storiesofarda.com')).catch(() => {})
        : Promise.resolve();
      const readonlymindPromise = isBackendEnabled()
        ? searchReadonlymindBooks(query, 10).then(makeMerge('readonlymind.com')).catch(() => {})
        : Promise.resolve();
      const adultfanfictionPromise = isBackendEnabled()
        ? searchAdultfanfictionBooks(query, 10).then(makeMerge('adult-fanfiction.org')).catch(() => {})
        : Promise.resolve();
      const masseffect2Promise = isBackendEnabled()
        ? searchMasseffect2Books(query, 10).then(makeMerge('masseffect2.in')).catch(() => {})
        : Promise.resolve();
      await Promise.all([
        engineSearch(
          query,
          (partial) => {
            setSearchResults(prev => {
              const merged = [...prev];
              for (const r of partial) {
                if (!seen.has(r.url)) {
                  seen.add(r.url);
                  merged.push(r);
                }
              }
              return rankResults(merged, currentQuery);
            });
          },
          (site, status, progress) => {
            if (progress) setSearchProgress({ done: progress.done, total: progress.total });
            setSearchStatus(`${site}: ${status}`);
          }
        ),
        lncrawlPromise,
        noveliPromise,
        lightNovelToPromise,
        novelRollPromise,
        novelPingPromise,
        readNovelEuPromise,
        wuxiadreamsPromise,
        mubooksPromise,
        readNovelPromise,
        nobadnovelPromise,
        mvlempyrPromise,
        alphapolisPromise,
        asianovelPromise,
        literoticaPromise,
        dasuitlPromise,
        xiaxueNovelsPromise,
        novelbuddyPromise,
        novelphoenixPromise,
        truyenfullPromise,
        skynovelsPromise,
        chireadsPromise,
        novelfrancePromise,
        xperimentalhamidPromise,
        psychficPromise,
        siyePromise,
        midnightwhispersPromise,
        mttPromise,
        narutoficPromise,
        walkingtheplankPromise,
        whoficPromise,
        gluttonyfictionPromise,
        lumosPromise,
        mediaminerPromise,
        althistoryPromise,
        pmdfanfictionPromise,
        touchfluffytailPromise,
        trekfanfictionPromise,
        fictionalleyPromise,
        storiesofardaPromise,
        readonlymindPromise,
        adultfanfictionPromise,
        masseffect2Promise,
      ]);
      setSearchStatus('');
    } catch (err) {
      if (err instanceof Error && err.message === '__cancelled__') {
        // silent — user picked a result or cleared
      } else {
        toast({
          title: 'Search failed',
          description: err instanceof Error ? err.message : 'Try pasting a URL instead.',
          variant: 'destructive',
        });
      }
    } finally {
      setIsSearching(false);
    }
  };

  /** Stop searching but keep whatever results we already collected. */
  const stopSearch = () => {
    cancelSearch();
    setIsSearching(false);
    setSearchStatus('');
  };

  const clearSearch = () => {
    cancelSearch();
    setIsSearching(false);
    setSearchResults([]);
    setSearchStatus('');
    setSearchProgress({ done: 0, total: 0 });
    setSourceFilter('all');
    setLastQuery('');
  };


  const sourceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of searchResults) {
      const src = r.source || 'other';
      counts.set(src, (counts.get(src) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [searchResults]);

  const filteredResults = useMemo(
    () => (sourceFilter === 'all' ? searchResults : searchResults.filter(r => (r.source || 'other') === sourceFilter)),
    [searchResults, sourceFilter]
  );


  // Load saved settings from localStorage
  useEffect(() => {
    const domain = extractDomain(tocUrl);
    if (domain) {
      const saved = localStorage.getItem(`epub-converter-${domain}`);
      if (saved) {
        const config = JSON.parse(saved);
        setTocSelector(config.tocSelector || '');
        setContentSelector(config.contentSelector || '');
      }
    }
  }, [tocUrl]);

  // Auto-detect site and apply config
  useEffect(() => {
    if (tocUrl) {
      const config = getSiteConfig(tocUrl);
      if (config) {
        setSelectedSite(config.name);
        setTocSelector(config.tocSelector);
        setContentSelector(config.contentSelector);
        
        // Extract title from URL if possible
        const urlTitle = extractTitleFromUrl(tocUrl);
        if (urlTitle && !metadata.title) {
          setMetadata(prev => ({ ...prev, title: urlTitle }));
        }
      }
    }
  }, [tocUrl]);

  const handleSiteSelect = (siteName: string) => {
    const site = SUPPORTED_SITES.find(s => s.name === siteName);
    if (site) {
      setSelectedSite(siteName);
      setTocSelector(site.tocSelector);
      setContentSelector(site.contentSelector);
    }
  };

  // Always points at the latest submit (fresh metadata) for the auto-start.
  const submitRef = useRef<() => void>(() => {});
  useEffect(() => {
    submitRef.current = () => handleSubmit({ preventDefault() {} } as React.FormEvent);
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    const value = tocUrl.trim();
    if (!value) {
      toast({
        title: "Enter a URL or search term",
        description: "Paste a novel's table-of-contents URL, or type a novel name to search.",
        variant: "destructive"
      });
      return;
    }

    // If it's not a URL, run a search instead of trying to fetch
    if (!isUrlLike(value)) {
      runSearch(value);
      return;
    }

    // Removed-site links are refused with a notice instead of a conversion attempt.
    const removedSite = removedSiteFor(value);
    if (removedSite) {
      removedSiteToast(removedSite);
      return;
    }

    // Save settings to localStorage
    const domain = extractDomain(value);
    if (domain) {
      localStorage.setItem(`epub-converter-${domain}`, JSON.stringify({
        tocSelector,
        contentSelector
      }));
    }

    onSubmit({
      tocUrl: value,
      tocSelector,
      contentSelector,
      metadata,
      chapterRange,
      fontFamily,
      includeIndex,
      editableUrls
    });
  };

  const [showAdvanced, setShowAdvanced] = useState(false);
  const trimmed = tocUrl.trim();
  const hasUrl = trimmed.length > 0 && isUrlLike(trimmed);
  const hasQuery = trimmed.length > 0 && !isUrlLike(trimmed);

  // Memoised so typing in the box (each keystroke / backspace) does not re-render every result.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const resultsBlock = useMemo(() => (
(searchResults.length > 0 || isSearching) && (
              <Card className="mt-5 p-4 sm:p-5 bg-card border border-border/80 shadow-lg rounded-2xl animate-in fade-in slide-in-from-top-2 duration-300">
                <div className="pb-3 mb-3 border-b border-border/60 space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      {isSearching ? (
                        <span className="flex items-center gap-2 text-xs font-semibold text-primary">
                          <span className="w-2 h-2 rounded-full bg-primary animate-pulse shrink-0" />
                          <span className="truncate">{searchStatus || 'Searching across sites…'}</span>
                        </span>
                      ) : (
                        <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                          {filteredResults.length} result{filteredResults.length === 1 ? '' : 's'}{lastQuery ? ` for “${lastQuery}”` : ''}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={isSearching ? stopSearch : clearSearch}
                      className="shrink-0 text-xs text-muted-foreground hover:text-foreground font-medium px-2 py-0.5 rounded bg-muted/60 hover:bg-muted transition-colors inline-flex items-center gap-1"
                    >
                      <X className="w-3.5 h-3.5" /> {isSearching ? 'Stop' : 'Clear'}
                    </button>
                  </div>

                  {isSearching && searchProgress.total > 0 && (
                    <div className="space-y-1">
                      <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                        <div
                          className="h-full bg-primary transition-all duration-300"
                          style={{ width: `${Math.min(100, (searchProgress.done / searchProgress.total) * 100)}%` }}
                        />
                      </div>
                      <div className="text-[11px] text-muted-foreground font-medium">
                        {searchProgress.done} of {searchProgress.total} sources searched · {searchResults.length} novels found
                      </div>
                    </div>
                  )}

                  {sourceCounts.length > 1 && (
                    <div className="flex gap-1.5 overflow-x-auto no-scrollbar pt-0.5">
                      <button
                        type="button"
                        onClick={() => setSourceFilter('all')}
                        className={`shrink-0 rounded-full px-3 py-0.5 text-xs font-semibold transition-all ${sourceFilter === 'all' ? 'bg-primary text-primary-foreground shadow-2xs' : 'bg-muted/70 text-muted-foreground hover:text-foreground hover:bg-muted'}`}
                      >
                        All ({searchResults.length})
                      </button>
                      {sourceCounts.map(([src, count]) => (
                        <button
                          key={src}
                          type="button"
                          onClick={() => setSourceFilter(src)}
                          className={`shrink-0 rounded-full px-3 py-0.5 text-xs font-semibold transition-all ${sourceFilter === src ? 'bg-primary text-primary-foreground shadow-2xs' : 'bg-muted/70 text-muted-foreground hover:text-foreground hover:bg-muted'}`}
                        >
                          {src} ({count})
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Search result items styled like Google search results */}
                <div className="max-h-[460px] overflow-y-auto space-y-4 pr-1 divide-y divide-border/30">
                  {filteredResults.map((r) => (
                    <div
                      key={r.url}
                      className="group pt-3.5 first:pt-0 flex flex-col sm:flex-row sm:items-start justify-between gap-3 p-3 rounded-xl hover:bg-muted/30 transition-all"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setTocUrl(r.url);
                          if (r.title && !metadata.title) {
                            setMetadata(prev => ({ ...prev, title: r.title }));
                          }
                          clearSearch();
                        }}
                        className="min-w-0 flex-1 text-left space-y-1"
                      >
                        {/* Domain & Source line (Google style top breadcrumb) */}
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground font-mono">
                          <span className="font-semibold text-primary/90 bg-primary/10 px-2 py-0.5 rounded text-[10px] tracking-wider uppercase font-sans">
                            {r.source}
                          </span>
                          <span className="truncate text-muted-foreground/70 text-[11px]">{r.url}</span>
                        </div>

                        {/* Title */}
                        <div className="font-semibold text-sm sm:text-base text-foreground group-hover:text-primary transition-colors leading-snug line-clamp-2">
                          {r.title || 'Untitled Novel'}
                        </div>

                        {/* Snippet / Description text */}
                        {r.snippet && (
                          <div className="text-xs sm:text-sm text-muted-foreground/80 line-clamp-2 leading-relaxed font-normal">
                            {r.snippet}
                          </div>
                        )}
                      </button>

                      {/* Right Action buttons */}
                      <div className="shrink-0 flex items-center gap-2 pt-1 sm:pt-0 sm:self-center">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setTocUrl(r.url);
                            const newMeta = r.title && !metadata.title
                              ? { ...metadata, title: r.title }
                              : metadata;
                            if (r.title && !metadata.title) setMetadata(newMeta);
                            clearSearch();
                            const domain = extractDomain(r.url);
                            if (domain) {
                              localStorage.setItem(`epub-converter-${domain}`, JSON.stringify({ tocSelector, contentSelector }));
                            }
                            onSubmit({
                              tocUrl: r.url,
                              tocSelector,
                              contentSelector,
                              metadata: newMeta,
                              chapterRange,
                              fontFamily,
                              includeIndex,
                              editableUrls,
                            });
                          }}
                          className="h-8 sm:h-9 px-3 text-xs font-bold gap-1.5 shadow-2xs hover:bg-primary hover:text-primary-foreground transition-all"
                        >
                          <Download className="w-3.5 h-3.5 shrink-0" />
                          <span>EPUB</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={(e) => { e.stopPropagation(); clearSearch(); openLiveReader(r.url); }}
                          className="h-8 sm:h-9 px-3 text-xs font-bold gap-1.5 border-border hover:border-primary hover:text-primary transition-all"
                        >
                          <BookOpenCheck className="w-3.5 h-3.5 shrink-0" />
                          <span>Read</span>
                        </Button>
                      </div>
                    </div>
                  ))}

                  {isSearching && (
                    Array.from({ length: searchResults.length === 0 ? 3 : 1 }).map((_, i) => (
                      <div key={`skel-${i}`} className="pt-3 flex items-center gap-3 animate-pulse">
                        <div className="flex-1 space-y-2">
                          <div className="h-3 bg-muted rounded w-1/4" />
                          <div className="h-4 bg-muted/80 rounded w-3/4" />
                        </div>
                        <div className="h-8 w-24 bg-muted rounded-lg" />
                      </div>
                    ))
                  )}
                </div>
              </Card>
            )
  ), [searchResults, filteredResults, isSearching, searchStatus, searchProgress, sourceFilter, sourceCounts, lastQuery, metadata, isConverting, hasFetchedChapters]);

  return (
    <div className="w-full max-w-5xl mx-auto">
      <Suspense fallback={null}>
        {liveReaderOpen && (
          <LiveReaderModal
            open={liveReaderOpen}
            url={liveReaderUrl}
            onClose={() => setLiveReaderOpen(false)}
          />
        )}
      </Suspense>
      <form onSubmit={handleSubmit} className="space-y-10">
        {/* Search-engine style hero */}
        <div className="flex flex-col items-center justify-center gap-5 sm:gap-8 pt-4 sm:pt-10">
          {/* Wordmark */}
          <div className="text-center space-y-2 sm:space-y-3 px-2">
            <div className="inline-flex items-center gap-2 rounded-full border border-border bg-secondary/60 px-3 py-1 text-[11px] sm:text-xs text-muted-foreground">
              <Sparkles className="w-3.5 h-3.5 text-primary" />
              Web novels, beautifully bound
            </div>
            <h1 className="font-display text-4xl sm:text-6xl md:text-7xl font-extrabold tracking-tight leading-none">
              <span className="text-foreground">Link</span>
              <span className="text-primary">To</span>
              <span className="text-foreground">Epub</span>
              <span className="text-primary">.</span>
            </h1>
            <p className="text-muted-foreground text-sm max-w-lg mx-auto leading-relaxed">
              Paste a TOC or chapter URL to convert, or type a novel name to search.
            </p>
          </div>

          {/* Search Bar - Compact Google-style pill */}
          <div className="w-full max-w-2xl sm:max-w-3xl px-2 sm:px-4">
            <div className="group relative flex items-center rounded-full bg-card border-2 border-border/80 shadow-md transition-all duration-300 focus-within:border-primary focus-within:ring-4 focus-within:ring-primary/10 hover:border-primary/40 hover:shadow-lg">
              <Search className="w-4 h-4 sm:w-5 sm:h-5 text-muted-foreground absolute left-4 sm:left-5 pointer-events-none transition-colors group-focus-within:text-primary" />
              <Input
                id="toc-url"
                type="text"
                inputMode="search"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                value={tocUrl}
                onChange={(e) => { setTocUrl(e.target.value); setLncrawlNoContent(false); }}
                placeholder="Paste TOC URL or search a novel…"
                className="h-11 sm:h-13 pl-11 sm:pl-13 pr-24 sm:pr-28 text-sm sm:text-base rounded-full border-0 bg-transparent shadow-none focus-visible:ring-0 text-foreground placeholder:text-muted-foreground/70"
              />
              <Button
                type="submit"
                disabled={isConverting || isSearching || trimmed.length === 0}
                className="absolute right-1.5 h-8 sm:h-10 rounded-full px-4 sm:px-5 bg-primary hover:bg-primary/90 text-primary-foreground font-bold text-xs sm:text-sm gap-1.5 shadow-sm transition-all"
              >
                {isConverting || isSearching ? (
                  <>
                    <div className="w-3.5 h-3.5 border-2 border-primary-foreground/40 border-t-primary-foreground rounded-full animate-spin" />
                    <span className="hidden md:inline">{isSearching ? 'Searching' : 'Working'}</span>
                  </>
                ) : (
                  <>
                    <span className="hidden sm:inline">{hasQuery ? 'Search' : 'Fetch'}</span>
                    {hasQuery ? <Search className="w-3.5 h-3.5" /> : <ArrowRight className="w-3.5 h-3.5" />}
                  </>
                )}
              </Button>
            </div>
            <div className="mt-2.5 flex flex-col sm:flex-row items-center justify-center gap-2 sm:gap-4 text-xs text-muted-foreground">
              {hasUrl && (
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => openLiveReader(trimmed)}
                    className="inline-flex items-center gap-1 text-primary hover:text-primary/80 transition-colors font-medium hover:underline"
                  >
                    <BookOpenCheck className="w-3.5 h-3.5" /> Read live instead
                  </button>
                  <span className="text-muted-foreground/30">|</span>
                  <a
                    href={trimmed}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:text-primary/80 transition-colors font-medium hover:underline"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Visit site
                  </a>
                </div>
              )}
            </div>

            {/* This site is having trouble — it runs on Heroku. */}
            {hasUrl && hostNeedsHeroku(trimmed) && (
              <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-left">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                <p className="text-xs leading-relaxed text-foreground/80">
                  This site is having trouble right now, so your download will run on our Heroku server. It may be slow or fail — if it does, please try again later.
                </p>
              </div>
            )}

            {/* How to use */}
            {!isSearching && searchResults.length === 0 && !isConverting && (
              <div className="mt-6 grid gap-3 sm:grid-cols-3 text-left">
                {[
                  { n: '1', t: 'Paste or search', d: 'Drop a table-of-contents or chapter link, or type a novel name to search supported sites.' },
                  { n: '2', t: 'Pick chapters', d: 'Review the detected title and author, then select a range, reorder or remove chapters.' },
                  { n: '3', t: 'Get your EPUB', d: 'Convert and download a clean EPUB, or open it in the built-in reader.' },
                ].map((s) => (
                  <div
                    key={s.n}
                    className="rounded-xl border border-border/80 bg-card/60 p-3.5 shadow-2xs hover:border-primary/40 hover:shadow-xs transition-all duration-200 group"
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/10 text-[11px] font-bold text-primary group-hover:bg-primary group-hover:text-primary-foreground transition-colors">
                        {s.n}
                      </span>
                      <span className="text-xs font-bold text-foreground">{s.t}</span>
                    </div>
                    <p className="text-[11px] leading-relaxed text-muted-foreground">{s.d}</p>
                  </div>
                ))}
              </div>
            )}

            {/* Recent searches */}
            {!isSearching && searchResults.length === 0 && recentSearches.length > 0 && (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground/70 mr-1">Recent</span>
                {recentSearches.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => { setTocUrl(q); runSearch(q); }}
                    className="rounded-full bg-secondary border border-border/50 px-2.5 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:border-primary/40 hover:bg-secondary/80 transition-all"
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}

            {/* No results */}
            <LibrarySuggestion query={isUrlLike(cleanUrl(tocUrl)) ? metadata.title : lastQuery} />

            {!isSearching && lastQuery && searchResults.length === 0 && (
              <Card className="mt-4 p-4 text-center text-sm text-muted-foreground border border-border">
                No results for “{lastQuery}”. Try a shorter title, or paste the novel's TOC URL directly.
              </Card>
            )}

            {/* Modern Search Engine Results UI (Google / DuckDuckGo layout) */}
            {resultsBlock}
          </div>


          {/* Modal triggers via custom events from the NavBar */}


          {/* Menu-controlled dialogs (headless triggers, loaded lazily) */}
          <Suspense fallback={null}>
            {supportedOpen && <SupportedSites open={supportedOpen} onOpenChange={setSupportedOpen} hideTrigger />}
            {adminOpen && <AdminPanel open={adminOpen} onOpenChange={setAdminOpen} hideTrigger />}
            {libraryOpen && <LibraryModal open={libraryOpen} onClose={() => setLibraryOpen(false)} />}
            {epubReaderOpen && <EpubReaderModal open={epubReaderOpen} onClose={() => setEpubReaderOpen(false)} />}
            {forumOpen && <ForumModal open={forumOpen} onClose={() => setForumOpen(false)} />}
          </Suspense>


        </div>




        {/* Settings card — hidden once chapters are loaded; ChapterManager handles the rest */}
        {hasUrl && (
          <Card className="p-4 sm:p-6 bg-gradient-card shadow-card border-0 space-y-5 sm:space-y-6 animate-in fade-in slide-in-from-top-2 duration-300">

            {/* Title (required, kept visible) */}
            <div className="space-y-2">
              <Label htmlFor="title">Book Title *</Label>
              <Input
                id="title"
                value={metadata.title}
                onChange={(e) => setMetadata(prev => ({ ...prev, title: e.target.value }))}
                placeholder="Novel Title"
                required
              />
            </div>

            {/* Advanced toggle */}
            <button
              type="button"
              onClick={() => setShowAdvanced(v => !v)}
              className="text-sm text-primary hover:underline"
            >
              {showAdvanced ? 'Hide advanced options' : 'Show advanced options'}
            </button>

            {showAdvanced && (
              <div className="space-y-6">
                {/* Site Selection */}
                <div className="space-y-2">
                  <Label htmlFor="site-select" className="flex items-center gap-2">
                    <Globe className="w-4 h-4" />
                    Supported Sites (Optional)
                  </Label>
                  <Select value={selectedSite} onValueChange={handleSiteSelect}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select a site for auto-configuration" />
                    </SelectTrigger>
                    <SelectContent>
                      {SUPPORTED_SITES.map(site => (
                        <SelectItem key={site.domain} value={site.name}>
                          {site.name} ({site.domain})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Selectors */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="toc-selector" className="flex items-center gap-2">
                      <Settings className="w-4 h-4" />
                      Chapter Links Selector *
                    </Label>
                    <Input
                      id="toc-selector"
                      value={tocSelector}
                      onChange={(e) => setTocSelector(e.target.value)}
                      placeholder="a[href*='chapter']"
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="content-selector">Chapter Content Selector *</Label>
                    <Input
                      id="content-selector"
                      value={contentSelector}
                      onChange={(e) => setContentSelector(e.target.value)}
                      placeholder=".chapter-content"
                      required
                    />
                  </div>
                </div>

                {/* Chapter Range */}
                <div className="space-y-4 p-4 bg-muted/50 rounded-lg">
                  <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground flex items-center gap-2">
                    <Hash className="w-4 h-4" />
                    Chapter Selection
                  </h3>
                  <div className="flex items-center space-x-2">
                    <Switch
                      id="use-all-chapters"
                      checked={chapterRange.useAll}
                      onCheckedChange={(checked) => setChapterRange(prev => ({ ...prev, useAll: checked }))}
                    />
                    <Label htmlFor="use-all-chapters">Convert all chapters</Label>
                  </div>
                  {!chapterRange.useAll && (
                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label htmlFor="start-chapter">Start Chapter</Label>
                        <Input
                          id="start-chapter"
                          type="number"
                          min="1"
                          value={rangeText.start}
                          onChange={(e) => {
                            const v = e.target.value;
                            setRangeText(p => ({ ...p, start: v }));
                            const n = parseInt(v);
                            if (n > 0) setChapterRange(prev => ({ ...prev, start: n }));
                          }}
                          onBlur={() => setRangeText(p => ({ ...p, start: String(chapterRange.start) }))}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="end-chapter">End Chapter</Label>
                        <Input
                          id="end-chapter"
                          type="number"
                          min="1"
                          value={rangeText.end}
                          onChange={(e) => {
                            const v = e.target.value;
                            setRangeText(p => ({ ...p, end: v }));
                            const n = parseInt(v);
                            if (n > 0) setChapterRange(prev => ({ ...prev, end: n }));
                          }}
                          onBlur={() => setRangeText(p => ({ ...p, end: String(chapterRange.end) }))}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Font */}
                <div className="space-y-2">
                  <Label htmlFor="font-family" className="flex items-center gap-2">
                    <Type className="w-4 h-4" />
                    Font Family
                  </Label>
                  <Select value={fontFamily} onValueChange={setFontFamily}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Georgia">Georgia (Default)</SelectItem>
                      <SelectItem value="Merriweather">Merriweather</SelectItem>
                      <SelectItem value="Crimson Text">Crimson Text</SelectItem>
                      <SelectItem value="Libre Baskerville">Libre Baskerville</SelectItem>
                      <SelectItem value="Source Serif Pro">Source Serif Pro</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {/* Metadata */}
                <div className="space-y-4 p-4 bg-muted/50 rounded-lg">
                  <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground flex items-center gap-2">
                    <List className="w-4 h-4" />
                    Book Metadata
                  </h3>
                  <div className="space-y-2">
                    <Label htmlFor="author">Author</Label>
                    <Input
                      id="author"
                      value={metadata.author}
                      onChange={(e) => setMetadata(prev => ({ ...prev, author: e.target.value }))}
                      placeholder="Author Name"
                    />
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="language">Language</Label>
                      <Input
                        id="language"
                        value={metadata.language}
                        onChange={(e) => setMetadata(prev => ({ ...prev, language: e.target.value }))}
                        placeholder="en"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="fileName">Filename</Label>
                      <Input
                        id="fileName"
                        value={metadata.fileName || ''}
                        onChange={(e) => setMetadata(prev => ({ ...prev, fileName: e.target.value }))}
                        placeholder="novel.epub"
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="coverUrl">Cover Image URL</Label>
                    <Input
                      id="coverUrl"
                      value={metadata.coverUrl || ''}
                      onChange={(e) => setMetadata(prev => ({ ...prev, coverUrl: e.target.value }))}
                      placeholder="https://…/cover.jpg"
                    />
                    {metadata.coverUrl && (
                      <div className="mt-2 w-24 shrink-0" style={{ aspectRatio: '2/3', minHeight: '144px' }}>
                        <img
                          src={metadata.coverUrl}
                          alt="Cover preview"
                          width={96}
                          height={144}
                          className="h-full w-full rounded border border-border object-cover"
                          onError={(e) => ((e.currentTarget.parentElement!.style.display = 'none'))}
                          loading="lazy"
                          decoding="async"
                        />
                      </div>
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="description">Description (Optional)</Label>
                    <Textarea
                      id="description"
                      value={metadata.description}
                      onChange={(e) => setMetadata(prev => ({ ...prev, description: e.target.value }))}
                      placeholder="Brief description of the novel..."
                      rows={3}
                    />
                  </div>
                </div>

                <Suspense fallback={null}>
                  <div className="flex flex-wrap gap-2 justify-center pt-2">
                    <SupportedSites />
                    <AdminPanel />
                  </div>
                </Suspense>
              </div>
            )}

            {lncrawlNoContent && (
              <Alert variant="destructive">
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>No chapters fetched yet on lncrawl</AlertTitle>
                <AlertDescription>
                  This novel lists chapters, but none of them have been fetched on lncrawl.bitanon.dev yet, so there is nothing to convert. Open it there and fetch the chapters first, then try again.
                </AlertDescription>
              </Alert>
            )}

            <Button
              type="submit"
              disabled={isConverting}
              aria-label={isConverting ? 'Working, please wait' : hasFetchedChapters ? 'Refetch Chapters' : 'Fetch Chapters'}
              className="w-full bg-gradient-primary hover:shadow-glow transition-smooth text-lg py-6"
            >
              {isConverting ? (
                <div className="flex items-center gap-2">
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Working...
                </div>
              ) : hasFetchedChapters ? (
                <div className="flex items-center gap-2">
                  <BookOpen className="w-5 h-5" />
                  Refetch Chapters
                </div>
              ) : (
                'Fetch Chapters'
              )}
            </Button>
          </Card>
        )}
      </form>
    </div>
  );
}

function extractTitleFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);

    const junk = /^(novel|novels|book|books|series|story|stories|read|title|manga|fiction|n|b|s)$/i;
    const isNoise = (s: string) =>
      !s || junk.test(s) || /^\d+$/.test(s) || /^[0-9a-f]{8,}$/i.test(s);

    // Walk backwards to the last meaningful, word-like segment.
    let slug = '';
    for (let i = segments.length - 1; i >= 0; i--) {
      const candidate = segments[i].replace(/\.(x?html?|php|aspx?|jsp)$/i, '');
      if (!isNoise(candidate) && /[a-z]{3}/i.test(candidate)) {
        slug = candidate;
        break;
      }
    }
    if (!slug) return '';

    return decodeURIComponent(slug)
      .replace(/[-_+]+/g, ' ')
      // drop trailing ids / hashes / "novel" suffixes left in the slug
      .replace(/\s+(\d{3,}|[0-9a-f]{8,})$/i, '')
      .replace(/\s+(novel|raw|chapter\s*\d*)$/i, '')
      .replace(/[^\p{L}\p{N}'’,!?.:& ]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b\p{Ll}/gu, l => l.toUpperCase());
  } catch {
    return '';
  }
}
