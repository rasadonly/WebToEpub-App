import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { LibraryEntry, deleteLibraryFile, fetchAdminLibrary } from '@/utils/backend';
import { matchesLibrarySearch } from '@/utils/librarySearch';
import { Note, RefreshButton, Row, SearchBox, Section } from './shared';

const SHOWN = 50;
const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${(bytes / 1e6).toFixed(1)} MB`);

export function LibraryTab() {
  const [books, setBooks] = useState<LibraryEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [deleting, setDeleting] = useState('');
  const query = useDeferredValue(search);
  const { toast } = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setBooks(await fetchAdminLibrary());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const total = useMemo(() => (books || []).reduce((sum, b) => sum + b.size, 0), [books]);
  const found = useMemo(() => (books || []).filter((b) => matchesLibrarySearch(b.title, '', query)), [books, query]);

  const remove = async (book: LibraryEntry) => {
    if (!window.confirm(`Delete “${book.title}” from the library for everyone? This cannot be undone.`)) return;
    setDeleting(book.path);
    try {
      await deleteLibraryFile(book.path);
      setBooks((all) => all && all.filter((b) => b.path !== book.path));
      toast({ title: `Deleted “${book.title}”` });
    } catch (e) {
      toast({ title: 'Could not delete the book', description: (e as Error).message, variant: 'destructive' });
    } finally {
      setDeleting('');
    }
  };

  return (
    <Section title="Library" action={<RefreshButton busy={loading} onClick={load} />}>
      {error && <p role="alert" className="text-xs text-destructive">The library could not be loaded: {error}</p>}
      {!books && loading && <Note>Loading the library…</Note>}
      {books && (
        <>
          <Note>{books.length.toLocaleString()} EPUBs, {size(total)} in total</Note>
          <SearchBox value={search} onChange={setSearch} label="Search every EPUB by title" />
          {!found.length && <Note>No EPUB matches.</Note>}
          {found.slice(0, SHOWN).map((b) => (
            <Row key={b.path}>
              <div className="min-w-0">
                <p className="break-words font-medium">{b.title}</p>
                <p className="truncate text-xs text-muted-foreground">{b.path} · {size(b.size)}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button asChild size="sm" variant="outline" className="h-7 px-2 text-xs">
                  <a href={b.url} rel="noopener noreferrer"><Download className="mr-1 h-3 w-3" />Download</a>
                </Button>
                <Button
                  type="button" size="sm" variant="outline" disabled={deleting === b.path} onClick={() => remove(b)}
                  className="h-7 px-2 text-xs text-red-600 hover:text-accent-foreground dark:text-red-400"
                >
                  <Trash2 className="mr-1 h-3 w-3" />Delete
                </Button>
              </div>
            </Row>
          ))}
          {found.length > SHOWN && <Note>Showing the newest {SHOWN} of {found.length.toLocaleString()}. Search to narrow the list.</Note>}
        </>
      )}
    </Section>
  );
}
