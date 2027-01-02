import { useEffect, useState } from 'react';
import { Download, Loader2, X, CheckCircle2, Sparkles, BookOpen, Database, CalendarDays } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import { LibraryBook, libraryGetCommunity, librarySearchCommunity, libraryDownloadHF } from '@/utils/webtoepub/bridge';
import { normalizeBookSearch as norm, libraryMatchScore as matchScore } from '@/utils/librarySearch';
import { openLibraryBookInReader } from '@/utils/readLibraryBook';

function titleToHue(title: string) {
  let hash = 0;
  for (let i = 0; i < title.length; i++) hash = Math.imul(31, hash) + title.charCodeAt(i) | 0;
  return Math.abs(hash) % 360;
}

interface Props {
  query: string;
}

export default function LibrarySuggestion({ query }: Props) {
  const [matches, setMatches] = useState<LibraryBook[]>([]);
  const [dismissed, setDismissed] = useState('');
  const [downloading, setDownloading] = useState<Record<string, 'loading' | 'done'>>({});
  const { toast } = useToast();

  useEffect(() => {
    if (dismissed && dismissed !== query) setDismissed('');
    const q = query.trim();
    if (norm(q).length < 3) { setMatches([]); return; }
    let alive = true;

    const score = (books: LibraryBook[]) => books
      .map((b) => ({ b, s: matchScore(b.title, q) }))
      .filter((x) => x.s >= 0.75)
      .sort((x, y) => y.s - x.s || (y.b.size || 0) - (x.b.size || 0))
      .slice(0, 3)
      .map((x) => x.b);

    const t = window.setTimeout(() => {
      // Server index search first (tiny response). The old route scored
      // the whole 57k-book list locally; on a phone that download/parse
      // failing or timing out silently hid every library match.
      librarySearchCommunity(q)
        .then((books) => { if (alive) setMatches(books); })
        .catch(() => {
          if (!alive) return;
          libraryGetCommunity((updated) => {
            if (alive) setMatches(score(updated));
          })
            .then((books) => { if (alive) setMatches(score(books)); })
            .catch(() => alive && setMatches([]));
        });
    }, 400);

    return () => { alive = false; window.clearTimeout(t); };
  }, [query, dismissed]);

  if (!matches.length || dismissed === query) return null;

  const download = async (book: LibraryBook) => {
    if (downloading[book.id]) return;
    setDownloading((d) => ({ ...d, [book.id]: 'loading' }));
    try {
      const blob = await libraryDownloadHF(book.handle);
      const name = `${(book.title || 'book').replace(/[\\/:*?"<>|]+/g, '').replace(/\.epub$/i, '')}.epub`;
      const url = URL.createObjectURL(new Blob([blob], { type: 'application/epub+zip' }));
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setDownloading((d) => ({ ...d, [book.id]: 'done' }));
      setTimeout(() => setDownloading((d) => { const n = { ...d }; delete n[book.id]; return n; }), 2500);
    } catch (e) {
      setDownloading((d) => { const n = { ...d }; delete n[book.id]; return n; });
      toast({ title: 'Download failed', description: e instanceof Error ? e.message : 'Please try again.', variant: 'destructive' });
    }
  };

  const read = (book: LibraryBook) => {
    // Instant: reader opens now, EPUB downloads inside it with progress.
    openLibraryBookInReader(book);
  };

  const formatDate = (iso?: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  };

  return (
    <Card className="mt-4 p-4 border border-primary/30 bg-primary/5 rounded-2xl animate-in fade-in slide-in-from-top-2 duration-200">
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5 text-primary" />
          <span className="text-xs font-semibold text-foreground">Already in the Community Library</span>
        </div>
        <button
          type="button"
          onClick={() => setDismissed(query)}
          aria-label="Dismiss"
          className="w-6 h-6 rounded-md flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-all"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Books */}
      <div className="flex flex-col gap-2">
        {matches.map((b) => {
          const state = downloading[b.id];
          return (
            <div key={b.id} className="flex gap-3 p-3 rounded-xl bg-background border border-border shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:border-primary/30 transition-all min-w-0">
              {/* Small single first-letter tile — only name/info exist, no cover art */}
              <div
                aria-hidden="true"
                className="w-11 h-11 shrink-0 rounded-lg flex items-center justify-center font-display font-semibold text-lg text-white/95 select-none"
                style={{ background: `linear-gradient(140deg, hsl(${titleToHue(b.title)}deg 45% 32%), hsl(${(titleToHue(b.title) + 40) % 360}deg 50% 18%))` }}
              >
                {(b.title.trim()[0] || '?').toUpperCase()}
              </div>
              <div className="flex-1 min-w-0 flex flex-col">
              <p className="text-[15px] font-semibold leading-snug break-words text-foreground" title={b.title}>{b.title}</p>
              {(b.size || b.uploadedAt) && (
                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
                  {b.size ? (
                    <span className="inline-flex items-center gap-1 shrink-0 tabular-nums">
                      <Database className="w-3 h-3" aria-hidden="true" />
                      {(b.size / 1_048_576).toFixed(1)} MB
                    </span>
                  ) : null}
                  {b.size && b.uploadedAt ? <span aria-hidden="true">•</span> : null}
                  {b.uploadedAt ? (
                    <span className="inline-flex items-center gap-1 shrink-0">
                      <CalendarDays className="w-3 h-3" aria-hidden="true" />
                      {formatDate(b.uploadedAt)}
                    </span>
                  ) : null}
                </div>
              )}
              <div className="mt-2 flex gap-2 w-full">
                <Button
                  type="button"
                  onClick={() => download(b)}
                  disabled={!!state}
                  aria-label={`Download ${b.title}`}
                  className={`flex-1 min-w-0 h-[34px] rounded-lg px-2 text-[12.5px] font-medium gap-1.5 [&_svg]:size-3.5 ${state === 'done' ? 'bg-success text-success-foreground hover:bg-success hover:text-success-foreground' : ''}`}
                >
                  {state === 'loading' && <Loader2 className="animate-spin" />}
                  {state === 'done' && <CheckCircle2 />}
                  {state !== 'loading' && state !== 'done' && <Download />}
                  <span className="truncate">{state === 'loading' ? 'Downloading' : state === 'done' ? 'Done!' : 'Download EPUB'}</span>
                </Button>
                <Button
                  type="button"
                  onClick={() => read(b)}
                  disabled={!!state}
                  aria-label={`Read ${b.title}`}
                  variant="outline"
                  className="flex-1 min-w-0 h-[34px] rounded-lg px-2 text-[12.5px] font-medium gap-1.5 border-primary/30 bg-primary/5 text-primary hover:bg-primary/10 hover:text-primary [&_svg]:size-3.5"
                >
                  <BookOpen />
                  <span className="truncate">Read EPUB</span>
                </Button>
              </div>
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Not the right book? Dismiss — your search keeps going.</p>
    </Card>
  );
}
