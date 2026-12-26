import { useState, useEffect, useRef } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Settings, Server, RefreshCw, Search, AlertTriangle, X, Download, RotateCcw, Trash2, Activity, Power } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import {
  isBackendEnabled,
  setBackendEnabled,
  getBackendUrl,
  setBackendUrl,
  backendHealthy,
  DEFAULT_BACKEND_URL,
  HEROKU_BACKEND_URL,
  getPinnedBackendUrl,
  clearBackendUrl,
  backendStatuses,
  BackendStatus,
  fetchAllJobs,
  AdminJob,
  cancelAdminJob,
  downloadAdminJob,
  retryAdminJob,
  fetchLibrarySummary,
  LibraryEntry,
  deleteLibraryFile,
  fetchSiteHealth,
  SiteHealth,
  restartBackend,
  getAdminSecret,
  setAdminSecret,
} from '@/utils/backend';

/** Short display form of a visitor id (random per-browser token). */
function shortUid(uid?: string): string {
  if (!uid) return '—';
  return uid.length > 10 ? `${uid.slice(0, 8)}…` : uid;
}

/** Hostname of a job's source link, for grouping failures by site. */
function jobDomain(tocUrl?: string): string {
  try {
    return new URL(tocUrl || '').hostname.replace(/^www\./, '');
  } catch {
    return 'unknown site';
  }
}

function timeAgo(ts?: number): string {
  if (!ts) return '';
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const STATUS_STYLE: Record<string, string> = {
  queued: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  running: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  done: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  done_with_errors: 'bg-lime-100 text-lime-800 dark:bg-lime-900/40 dark:text-lime-300',
  error: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  cancelled: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300',
};

export function AdminPanel({ open, onOpenChange, hideTrigger }: { open?: boolean; onOpenChange?: (o: boolean) => void; hideTrigger?: boolean } = {}) {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [password, setPassword] = useState('');
  const [serverOn, setServerOn] = useState(true);
  const [serverUrl, setServerUrl] = useState(DEFAULT_BACKEND_URL);
  const [serverStatus, setServerStatus] = useState<'unknown' | 'checking' | 'up' | 'down'>('unknown');
  const [pinnedUrl, setPinnedUrl] = useState<string | null>(null);
  const [backendList, setBackendList] = useState<BackendStatus[]>([]);
  const [jobs, setJobs] = useState<AdminJob[]>([]);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobsError, setJobsError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [library, setLibrary] = useState<{ totalBooks: number; totalBytes: number; recent: LibraryEntry[] } | null>(null);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [librarySearch, setLibrarySearch] = useState('');
  const secretTimer = useRef<number>();
  const [siteHealth, setSiteHealth] = useState<SiteHealth[] | null>(null);
  const [siteHealthLoading, setSiteHealthLoading] = useState(false);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [restartingBackend, setRestartingBackend] = useState<string | null>(null);
  const { toast } = useToast();

  const refreshBackends = async () => {
    const list = await backendStatuses();
    setBackendList(list);
  };

  const refreshJobs = async () => {
    setJobsLoading(true);
    setJobsError('');
    try {
      setJobs(await fetchAllJobs());
    } catch (e) {
      setJobsError(String((e as Error)?.message || 'Could not load jobs.'));
    } finally {
      setJobsLoading(false);
    }
  };

  const refreshLibrary = async () => {
    setLibraryLoading(true);
    try {
      setLibrary(await fetchLibrarySummary());
    } catch {
      toast({ title: 'Could not load the library', variant: 'destructive' });
    } finally {
      setLibraryLoading(false);
    }
  };

  const runSiteHealthCheck = async () => {
    setSiteHealthLoading(true);
    try {
      setSiteHealth(await fetchSiteHealth());
    } catch {
      toast({ title: 'Site health check failed', variant: 'destructive' });
    } finally {
      setSiteHealthLoading(false);
    }
  };

  const handleCancelJob = async (job: AdminJob) => {
    setBusyJobId(job.id);
    try {
      await cancelAdminJob(job);
      toast({ title: `Cancelled "${job.title}"` });
      await refreshJobs();
    } catch {
      toast({ title: 'Could not cancel the job', variant: 'destructive' });
    } finally {
      setBusyJobId(null);
    }
  };

  const handleRetryJob = async (job: AdminJob) => {
    setBusyJobId(job.id);
    try {
      await retryAdminJob(job);
      toast({ title: `Retrying "${job.title}"` });
      await refreshJobs();
    } catch {
      toast({ title: 'Could not retry the job', variant: 'destructive' });
    } finally {
      setBusyJobId(null);
    }
  };

  const handleDeleteLibraryFile = async (entry: LibraryEntry) => {
    if (!window.confirm(`Delete "${entry.title}" from the library? This cannot be undone.`)) return;
    try {
      await deleteLibraryFile(entry.path);
      toast({ title: `Deleted "${entry.title}"` });
      await refreshLibrary();
    } catch {
      toast({ title: 'Could not delete that file', variant: 'destructive' });
    }
  };

  const handleRestartBackend = async (url: string, name: string) => {
    if (!window.confirm(`Restart the ${name} backend? It will be unavailable for a minute while it comes back up.`)) return;
    setRestartingBackend(url);
    try {
      await restartBackend(url);
      toast({ title: `${name} is restarting — give it a minute to come back` });
    } catch {
      toast({ title: 'Restart request failed', variant: 'destructive' });
    } finally {
      setRestartingBackend(null);
      refreshBackends();
    }
  };

  // Load jobs when the panel opens after login, then keep them fresh
  // while it stays open (active jobs move fast).
  useEffect(() => {
    if (!isAuthenticated || !open) return;
    refreshJobs();
    refreshLibrary();
    const timer = window.setInterval(refreshJobs, 15_000);
    return () => window.clearInterval(timer);
  }, [isAuthenticated, open]);

  const activeJobs = jobs.filter((j) => j.status === 'queued' || j.status === 'running');
  const pastJobs = jobs.filter((j) => j.status !== 'queued' && j.status !== 'running');
  const q = searchQuery.trim().toLowerCase();
  const filteredPastJobs = q
    ? pastJobs.filter((j) =>
        [j.title, j.tocUrl, j.uid, j.status, j.backendName, j.error]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q)),
      )
    : pastJobs;
  // Sites that failed, most failures first: domain, failed-job count,
  // total failed chapters across those jobs.
  const failedSites = Object.values(
    jobs
      .filter((j) => j.status === 'error')
      .reduce<Record<string, { domain: string; jobs: number; chapters: number }>>((acc, j) => {
        const domain = jobDomain(j.tocUrl);
        const entry = acc[domain] || { domain, jobs: 0, chapters: 0 };
        entry.jobs += 1;
        entry.chapters += j.failed || 0;
        acc[domain] = entry;
        return acc;
      }, {}),
  ).sort((a, b) => b.jobs - a.jobs || b.chapters - a.chapters);

  useEffect(() => {
    setServerOn(isBackendEnabled());
    setServerUrl(getBackendUrl());
    setPinnedUrl(getPinnedBackendUrl());
    refreshBackends();
  }, []);


  const handleLogin = async () => {
    try {
      const { data, error } = await supabase.functions.invoke('admin-login', {
        body: { password },
      });
      if (!error && data?.ok) {
        setIsAuthenticated(true);
        // One credential: the same password unlocks backend admin
        // endpoints (server verifies it via admin-login).
        setAdminSecret(password);
        setPassword('');
        toast({ title: 'Admin access granted' });
      } else {
        toast({ title: 'Invalid password', variant: 'destructive' });
      }
    } catch {
      toast({ title: 'Could not verify password', variant: 'destructive' });
    }
  };

  if (!isAuthenticated) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        {!hideTrigger && (
          <DialogTrigger asChild>
            <Button variant="outline" size="sm">
              <Settings className="mr-2 h-4 w-4" />
              Admin
            </Button>
          </DialogTrigger>
        )}

        <DialogContent>
          <DialogHeader>
            <DialogTitle>Admin Access</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="adminPassword">Password</Label>
              <Input
                id="adminPassword"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleLogin()}
              />
            </div>
            <Button onClick={handleLogin} className="w-full">
              Login
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {!hideTrigger && (
        <DialogTrigger asChild>
          <Button variant="outline" size="sm">
            <Settings className="mr-2 h-4 w-4" />
            Admin Panel
          </Button>
        </DialogTrigger>
      )}

      <DialogContent className="max-w-4xl w-[calc(100vw-1rem)] max-h-[90dvh] sm:max-h-[85vh] overflow-y-auto overflow-x-hidden p-3 sm:p-6">
        <DialogHeader>
          <DialogTitle>Admin Panel</DialogTitle>
        </DialogHeader>
        
        <div className="min-w-0 w-full space-y-6">
          <div className="space-y-1">
            <Label htmlFor="adminSecret">Admin secret</Label>
            <Input
              id="adminSecret"
              type="password"
              placeholder="Same as your admin password (auto-filled on login)"
              defaultValue={getAdminSecret()}
              onChange={(e) => {
                setAdminSecret(e.target.value.trim());
                // Re-list jobs as soon as the secret changes; without
                // this the panel stayed blank after pasting it (22 Dec).
                window.clearTimeout(secretTimer.current);
                secretTimer.current = window.setTimeout(() => { refreshJobs(); }, 600);
              }}
            />
          </div>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <Server className="h-4 w-4" />
                Server backend
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="text-xs text-muted-foreground">
                  When on, conversions run on the server and keep going even if the page is
                  closed. When off, everything runs in the browser exactly as before.
                </div>
                <Switch
                  checked={serverOn}
                  onCheckedChange={(v) => {
                    setServerOn(v);
                    setBackendEnabled(v);
                    toast({ title: v ? 'Server backend enabled' : 'Server backend disabled' });
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="backendUrl">Backend URL</Label>
                <div className="flex flex-wrap gap-2 pb-1">
                  <Button
                    type="button"
                    size="sm"
                    variant={pinnedUrl === null ? 'default' : 'outline'}
                    onClick={() => {
                      clearBackendUrl();
                      setPinnedUrl(null);
                      setServerUrl(getBackendUrl());
                      refreshBackends();
                      toast({ title: 'Heroku only — all jobs go to Heroku' });
                    }}
                  >
                    Auto
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={pinnedUrl === HEROKU_BACKEND_URL ? 'default' : 'outline'}
                    onClick={() => setServerUrl(HEROKU_BACKEND_URL)}
                  >
                    Heroku
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  {pinnedUrl === null
                    ? 'No pin — all jobs go to Heroku (the only backend).'
                    : 'Pinned to Heroku.'}
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    id="backendUrl"
                    value={serverUrl}
                    onChange={(e) => setServerUrl(e.target.value)}
                    placeholder={DEFAULT_BACKEND_URL}
                    className="min-w-0 flex-1"
                  />
                  <Button
                    variant="outline"
                    className="w-full shrink-0 sm:w-auto"
                    onClick={async () => {
                      setBackendUrl(serverUrl);
                      setPinnedUrl(getPinnedBackendUrl());
                      setServerStatus('checking');
                      const ok = await backendHealthy();
                      setServerStatus(ok ? 'up' : 'down');
                      refreshBackends();
                      toast({
                        title: ok ? 'Backend reachable' : 'Backend unreachable',
                        variant: ok ? undefined : 'destructive',
                      });
                    }}
                  >
                    Save & Test
                  </Button>
                </div>
                {serverStatus !== 'unknown' && (
                  <p className="text-xs text-muted-foreground">
                    Status:{' '}
                    {serverStatus === 'checking'
                      ? 'checking…'
                      : serverStatus === 'up'
                        ? 'online'
                        : 'offline (app falls back to browser mode)'}
                  </p>
                )}
                <div className="space-y-1 pt-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">Backends</span>
                    <Button type="button" size="sm" variant="ghost" onClick={refreshBackends}>
                      Refresh
                    </Button>
                  </div>
                  {backendList.length === 0 ? (
                    <p className="text-xs text-muted-foreground">checking…</p>
                  ) : (
                    backendList.map((b) => (
                      <div key={b.url} className="flex flex-col gap-0.5 text-xs sm:flex-row sm:items-center sm:justify-between sm:gap-2">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span className={`h-2 w-2 shrink-0 rounded-full ${b.up ? 'bg-green-500' : 'bg-red-500'}`} />
                          <span className="font-medium">{b.name}</span>
                          <span className="text-muted-foreground truncate min-w-0">{b.url.replace(/^https?:\/\//, '')}</span>
                        </span>
                        <span className="flex items-center gap-2 pl-3.5 sm:pl-0">
                          <span className="text-muted-foreground">
                            {b.up ? `${b.runningJobs} running · ${b.queuedJobs} queued` : 'unreachable'}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-6 px-1.5 text-xs"
                            disabled={restartingBackend === b.url}
                            onClick={() => handleRestartBackend(b.url, b.name)}
                            title={`Restart ${b.name}`}
                          >
                            <Power className="h-3 w-3" />
                            <span className="ml-1">Restart</span>
                          </Button>
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* ---- Active jobs: live across all backends ---- */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center justify-between">
                <span>Active jobs ({activeJobs.length})</span>
                <Button type="button" size="sm" variant="ghost" onClick={refreshJobs} disabled={jobsLoading}>
                  <RefreshCw className={`h-3.5 w-3.5 ${jobsLoading ? 'animate-spin' : ''}`} />
                  <span className="ml-1">Refresh</span>
                </Button>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {jobsError && jobs.length === 0 && (
                <p className="text-xs text-destructive">{jobsError}</p>
              )}
              {jobs.length === 0 && !jobsError && (
                <p className="text-xs text-muted-foreground">{jobsLoading ? 'Loading jobs…' : 'No jobs right now.'}</p>
              )}
              {activeJobs.length === 0 && jobs.length > 0 && (
                <p className="text-xs text-muted-foreground">Nothing running or queued right now.</p>
              )}
              {activeJobs.map((j) => (
                <div key={`${j.backend}-${j.id}`} className="rounded-lg border border-border p-3 space-y-1.5">
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                    <span className="text-sm font-medium leading-snug break-words">{j.title}</span>
                    <span className={`w-fit shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[j.status] || ''}`}>
                      {j.status === 'running' ? `Running ${j.completed}/${j.total}` : 'Queued'}
                    </span>
                  </div>
                  {j.tocUrl && (
                    <a
                      href={j.tocUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block text-xs text-primary hover:underline truncate"
                    >
                      {j.tocUrl}
                    </a>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span title={j.uid || ''}>User: <span className="font-mono">{shortUid(j.uid)}</span></span>
                    <span>Server: <span className="font-medium text-foreground">{j.backendName}</span></span>
                    <span>{j.phase}</span>
                    <span>{timeAgo(j.updatedAt)}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 px-1.5 text-xs text-red-600 hover:text-red-700 dark:text-red-400"
                      disabled={busyJobId === j.id}
                      onClick={() => handleCancelJob(j)}
                    >
                      <X className="h-3 w-3" />
                      <span className="ml-1">Cancel</span>
                    </Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          {/* ---- Past jobs: searchable history ---- */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Past jobs ({pastJobs.length})</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by title, link, user id, server or status…"
                  className="pl-8"
                />
              </div>
              {filteredPastJobs.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  {q ? 'No past jobs match that search.' : 'No finished jobs yet.'}
                </p>
              )}
              {filteredPastJobs.slice(0, 50).map((j) => (
                <div key={`${j.backend}-${j.id}`} className="rounded-lg border border-border p-3 space-y-1.5">
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                    <span className="text-sm font-medium leading-snug break-words">{j.title}</span>
                    <span className={`w-fit shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[j.status] || ''}`}>
                      {j.status === 'done_with_errors' ? 'Done with errors' : j.status}
                    </span>
                  </div>
                  {j.tocUrl && (
                    <a
                      href={j.tocUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block text-xs text-primary hover:underline truncate"
                    >
                      {j.tocUrl}
                    </a>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span title={j.uid || ''}>User: <span className="font-mono">{shortUid(j.uid)}</span></span>
                    <span>Server: <span className="font-medium text-foreground">{j.backendName}</span></span>
                    <span>
                      Failed: <span className={j.failed > 0 ? 'font-medium text-red-600 dark:text-red-400' : ''}>
                        {j.failed} / {j.total}
                      </span>
                    </span>
                    <span>{timeAgo(j.updatedAt)}</span>
                    {(j.status === 'done' || j.status === 'done_with_errors') && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-6 px-1.5 text-xs"
                        onClick={() => downloadAdminJob(j)}
                      >
                        <Download className="h-3 w-3" />
                        <span className="ml-1">Download EPUB</span>
                      </Button>
                    )}
                    {(j.status === 'error' || j.status === 'cancelled' || j.status === 'done_with_errors') && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-6 px-1.5 text-xs"
                        disabled={busyJobId === j.id}
                        onClick={() => handleRetryJob(j)}
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span className="ml-1">Retry</span>
                      </Button>
                    )}
                  </div>
                  {j.error && (
                    <p className="text-xs text-red-600 dark:text-red-400 break-words">{j.error}</p>
                  )}
                </div>
              ))}
              {filteredPastJobs.length > 50 && (
                <p className="text-xs text-muted-foreground">
                  Showing 50 of {filteredPastJobs.length} — narrow the search to see more.
                </p>
              )}
            </CardContent>
          </Card>

          {/* ---- Failed sites: where conversions are breaking ---- */}
          {failedSites.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-500" />
                  Failed sites
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {failedSites.map((s) => (
                  <div key={s.domain} className="flex flex-col gap-0.5 rounded-lg border border-border px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                    <span className="font-medium break-words">{s.domain}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {s.jobs} failed job{s.jobs === 1 ? '' : 's'} · {s.chapters} failed chapter{s.chapters === 1 ? '' : 's'}
                    </span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* ---- Library: totals + newest EPUBs, delete a bad one ---- */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center justify-between">
                <span>Library</span>
                <Button type="button" size="sm" variant="ghost" onClick={refreshLibrary} disabled={libraryLoading}>
                  <RefreshCw className={`h-3.5 w-3.5 ${libraryLoading ? 'animate-spin' : ''}`} />
                  <span className="ml-1">Refresh</span>
                </Button>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {library ? (
                <p className="text-sm">
                  <span className="font-medium">{library.totalBooks.toLocaleString()}</span> EPUBs ·{' '}
                  <span className="font-medium">{(library.totalBytes / 1e9).toFixed(1)} GB</span> total
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">{libraryLoading ? 'Loading library…' : 'Library not loaded yet.'}</p>
              )}
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={librarySearch}
                  onChange={(e) => setLibrarySearch(e.target.value)}
                  placeholder="Search recent EPUBs by title…"
                  className="pl-8"
                />
              </div>
              {(() => {
                const lq = librarySearch.trim().toLowerCase();
                const shown = (library?.recent || []).filter((e) =>
                  !lq || e.title.toLowerCase().includes(lq) || e.path.toLowerCase().includes(lq),
                );
                if (shown.length === 0) {
                  return <p className="text-xs text-muted-foreground">{lq ? 'No recent EPUB matches that search.' : 'No recent EPUBs to show.'}</p>;
                }
                return shown.map((e) => (
                  <div key={e.path} className="flex flex-col gap-1 rounded-lg border border-border px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium break-words">{e.title}</p>
                      <p className="text-xs text-muted-foreground truncate">{e.path} · {(e.size / 1e6).toFixed(1)} MB</p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 w-fit shrink-0 px-2 text-xs text-red-600 hover:text-red-700 dark:text-red-400"
                      onClick={() => handleDeleteLibraryFile(e)}
                    >
                      <Trash2 className="h-3 w-3" />
                      <span className="ml-1">Delete</span>
                    </Button>
                  </div>
                ));
              })()}
            </CardContent>
          </Card>

          {/* ---- Site health: probe the top sites live ---- */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <Activity className="h-4 w-4" />
                  Site health
                </span>
                <Button type="button" size="sm" variant="outline" onClick={runSiteHealthCheck} disabled={siteHealthLoading}>
                  {siteHealthLoading ? 'Checking…' : 'Check now'}
                </Button>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {!siteHealth && (
                <p className="text-xs text-muted-foreground">
                  Probes the 15 most-used novel sites from a backend and shows which answer and which are blocked.
                </p>
              )}
              {siteHealth && siteHealth.map((s) => (
                <div key={s.domain} className="flex flex-col gap-0.5 rounded-lg border border-border px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                  <span className="flex items-center gap-1.5 min-w-0">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${s.ok ? 'bg-green-500' : 'bg-red-500'}`} />
                    <span className="font-medium break-words">{s.domain}</span>
                  </span>
                  <span className="shrink-0 pl-3.5 text-xs text-muted-foreground sm:pl-0">
                    {s.ok
                      ? `reachable · ${s.ms}ms`
                      : s.blocked
                        ? 'blocked (anti-bot)'
                        : s.error
                          ? `unreachable · ${s.error}`
                          : `HTTP ${s.status || '—'}`}
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </DialogContent>
    </Dialog>
  );
}