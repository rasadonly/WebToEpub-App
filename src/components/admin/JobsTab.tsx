import { useMemo, useState } from 'react';
import { Download, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { BackendJob, adminJobDownloadUrl, canDownloadJob, cancelAdminJob, retryAdminJob } from '@/utils/backend';
import { Note, RefreshButton, SearchBox, Section, timeAgo } from './shared';

const STATUS: Record<BackendJob['status'], { label: string; style: string }> = {
  queued: { label: 'Waiting', style: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  running: { label: 'Running', style: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  done: { label: 'Done', style: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300' },
  done_with_errors: { label: 'Done, with gaps', style: 'bg-lime-100 text-lime-800 dark:bg-lime-900/40 dark:text-lime-300' },
  error: { label: 'Failed', style: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300' },
  cancelled: { label: 'Cancelled', style: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300' },
};

const FILTERS: { id: string; label: string; has: (j: BackendJob) => boolean }[] = [
  { id: 'all', label: 'All', has: () => true },
  { id: 'active', label: 'Active', has: (j) => j.status === 'queued' || j.status === 'running' },
  { id: 'failed', label: 'Failed', has: (j) => j.status === 'error' },
  { id: 'done', label: 'Done', has: (j) => j.status === 'done' || j.status === 'done_with_errors' },
  { id: 'cancelled', label: 'Cancelled', has: (j) => j.status === 'cancelled' },
];
const SHOWN = 50;

interface Props {
  jobs: BackendJob[] | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

export function JobsTab({ jobs, loading, onRefresh }: Props) {
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const { toast } = useToast();

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const has = FILTERS.find((f) => f.id === filter)!.has;
    const active = FILTERS[1].has;
    return (jobs || [])
      .filter((j) => has(j) && (!q || [j.title, j.tocUrl, j.uid, j.error].some((v) => v?.toLowerCase().includes(q))))
      .sort((a, b) => Number(active(b)) - Number(active(a)) || (b.updatedAt || 0) - (a.updatedAt || 0));
  }, [jobs, filter, search]);

  const act = async (job: BackendJob, work: (j: BackendJob) => Promise<void>, done: string, failed: string) => {
    setBusyId(job.id);
    try {
      await work(job);
      toast({ title: done });
      await onRefresh();
    } catch (e) {
      toast({ title: failed, description: (e as Error).message, variant: 'destructive' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Section title="Jobs" action={<RefreshButton busy={loading} onClick={onRefresh} />}>
      <SearchBox value={search} onChange={setSearch} label="Search by title, link, user or error" />
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter jobs">
        {FILTERS.map((f) => (
          <Button
            key={f.id}
            type="button"
            size="sm"
            variant={filter === f.id ? 'default' : 'outline'}
            aria-pressed={filter === f.id}
            className="h-7 px-2.5 text-xs"
            onClick={() => setFilter(f.id)}
          >
            {f.label} ({(jobs || []).filter(f.has).length})
          </Button>
        ))}
      </div>
      {!jobs && <Note>{loading ? 'Loading jobs…' : 'Jobs could not be loaded.'}</Note>}
      {jobs && !shown.length && <Note>{jobs.length ? 'No job matches.' : 'No jobs yet.'}</Note>}
      {shown.slice(0, SHOWN).map((j) => {
        const active = FILTERS[1].has(j);
        const retryable = !active && j.status !== 'done';
        return (
          <article key={j.id} className="space-y-1.5 rounded-lg border border-border p-3">
            <div className="flex items-start justify-between gap-3">
              <span className="min-w-0 break-words text-sm font-medium leading-snug">{j.title}</span>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS[j.status]?.style || ''}`}>
                {STATUS[j.status]?.label || j.status}
              </span>
            </div>
            {j.tocUrl && (
              <a href={j.tocUrl} target="_blank" rel="noopener noreferrer" className="block truncate text-xs text-primary hover:underline">
                {j.tocUrl}
              </a>
            )}
            {j.status === 'running' && j.total > 0 && (
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-primary" style={{ width: `${Math.min(100, (j.completed / j.total) * 100)}%` }} />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {active && <span>{j.phase}</span>}
              {j.total > 0 && <span>{j.completed} of {j.total} chapters</span>}
              {j.failed > 0 && <span className="font-medium text-red-600 dark:text-red-400">{j.failed} failed</span>}
              {j.uid && <span title={j.uid}>User <span className="font-mono">{j.uid.slice(0, 10)}</span></span>}
              <span>{timeAgo(j.updatedAt)}</span>
            </div>
            {j.error && <p className="break-words text-xs text-red-600 dark:text-red-400">{j.error}</p>}
            <div className="flex flex-wrap gap-2 empty:hidden">
              {active && (
                <Button
                  type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busyId === j.id}
                  onClick={() => act(j, cancelAdminJob, `Cancelled “${j.title}”`, 'Could not cancel the job')}
                >
                  <X className="mr-1 h-3 w-3" />Cancel
                </Button>
              )}
              {canDownloadJob(j) && (
                <Button asChild size="sm" variant="outline" className="h-7 px-2 text-xs">
                  <a href={adminJobDownloadUrl(j)} download><Download className="mr-1 h-3 w-3" />Download</a>
                </Button>
              )}
              {retryable && j.tocUrl && j.kind !== 'raw' && (
                <Button
                  type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busyId === j.id}
                  onClick={() => act(j, retryAdminJob, `Trying “${j.title}” again`, 'Could not start the job again')}
                >
                  <RotateCcw className="mr-1 h-3 w-3" />Try again
                </Button>
              )}
            </div>
          </article>
        );
      })}
      {shown.length > SHOWN && <Note>Showing {SHOWN} of {shown.length}. Search to narrow the list.</Note>}
    </Section>
  );
}
