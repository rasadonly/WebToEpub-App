import { FormEvent, useCallback, useEffect, useState } from 'react';
import { LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AdminSnapshot, adminLogin, fetchAdminSnapshot, getAdminSecret, isWrongPassword, setAdminSecret } from '@/utils/backend';
import { JobsTab } from './admin/JobsTab';
import { LibraryTab } from './admin/LibraryTab';
import { OverviewTab } from './admin/OverviewTab';
import { SitesTab } from './admin/SitesTab';

const TABS = ['Overview', 'Jobs', 'Library', 'Sites'] as const;
const REFRESH_MS = 15_000;

function LoginForm({ onLogin }: { onLogin: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setBusy(true);
    setError('');
    try {
      await adminLogin(password);
      onLogin();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="admin-password">Password</Label>
        <Input
          id="admin-password" type="password" autoComplete="current-password" autoFocus
          value={password} onChange={(e) => setPassword(e.target.value)}
          aria-invalid={Boolean(error)} aria-describedby={error ? 'admin-login-error' : undefined}
        />
        {error && <p id="admin-login-error" role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <Button type="submit" className="w-full" disabled={busy || !password}>{busy ? 'Checking…' : 'Log in'}</Button>
    </form>
  );
}

function Panel({ onLogout }: { onLogout: () => void }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>('Overview');
  const [snapshot, setSnapshot] = useState<AdminSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setSnapshot(await fetchAdminSnapshot());
      setError('');
    } catch (e) {
      // The password was changed since it was saved here.
      if (isWrongPassword(e)) return onLogout();
      setError((e as Error).name === 'AbortError' ? 'The server did not answer in time.' : (e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [onLogout]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const jobs = snapshot?.jobs || null;
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-4">
      <div className="flex items-center justify-between gap-2 border-b border-border">
        <div role="tablist" aria-label="Admin sections" className="flex min-w-0 overflow-x-auto">
          {TABS.map((name) => (
            <button
              key={name} type="button" role="tab" id={`admin-tab-${name}`} aria-selected={tab === name} aria-controls="admin-tab-panel"
              onClick={() => setTab(name)}
              className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors ${tab === name ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
            >
              {name}
            </button>
          ))}
        </div>
        <Button type="button" size="sm" variant="ghost" onClick={onLogout} aria-label="Log out">
          <LogOut className="h-4 w-4 sm:mr-1" />
          <span className="hidden sm:inline">Log out</span>
        </Button>
      </div>
      {error && (
        <p role="alert" className="rounded-lg border border-destructive/40 px-3 py-2 text-xs text-destructive">
          {error}{jobs ? ' The jobs shown may be out of date.' : ''}
        </p>
      )}
      <div role="tabpanel" id="admin-tab-panel" aria-labelledby={`admin-tab-${tab}`} className="min-h-0 overflow-y-auto overflow-x-hidden pr-1">
        {tab === 'Overview' && <OverviewTab snapshot={snapshot} />}
        {tab === 'Jobs' && <JobsTab jobs={jobs} loading={loading} onRefresh={refresh} />}
        {tab === 'Library' && <LibraryTab />}
        {tab === 'Sites' && <SitesTab jobs={jobs} />}
      </div>
    </div>
  );
}

export function AdminPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  // A saved password that no longer works is dropped by the first refresh.
  const [loggedIn, setLoggedIn] = useState(() => Boolean(getAdminSecret()));
  const logout = useCallback(() => {
    setAdminSecret('');
    setLoggedIn(false);
  }, []);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={loggedIn
          ? 'flex h-[90dvh] w-[calc(100vw-1rem)] max-w-4xl flex-col p-4 sm:h-[85vh] sm:p-6'
          : 'w-[calc(100vw-1rem)] max-w-sm'}
      >
        <DialogHeader>
          <DialogTitle>{loggedIn ? 'Admin panel' : 'Admin login'}</DialogTitle>
          <DialogDescription className={loggedIn ? 'sr-only' : undefined}>
            {loggedIn ? 'Server status, jobs, library and sites' : 'You stay logged in on this browser until you log out.'}
          </DialogDescription>
        </DialogHeader>
        {loggedIn ? <Panel onLogout={logout} /> : <LoginForm onLogin={() => setLoggedIn(true)} />}
      </DialogContent>
    </Dialog>
  );
}
