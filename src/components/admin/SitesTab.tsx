import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { BackendJob, SiteHealth, fetchSiteHealth } from '@/utils/backend';
import { Note, Row, Section, jobDomain } from './shared';

export function SitesTab({ jobs }: { jobs: BackendJob[] | null }) {
  const [health, setHealth] = useState<SiteHealth[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');

  const failures = useMemo(() => {
    const byDomain = new Map<string, { failed: number; all: number; lastError: string }>();
    // Newest first, so the first error seen for a site is its latest.
    for (const j of jobs || []) {
      const site = byDomain.get(jobDomain(j.tocUrl)) || { failed: 0, all: 0, lastError: '' };
      site.all++;
      if (j.status === 'error') {
        site.failed++;
        site.lastError ||= j.error || '';
      }
      byDomain.set(jobDomain(j.tocUrl), site);
    }
    return [...byDomain].filter(([, s]) => s.failed).sort((a, b) => b[1].failed - a[1].failed);
  }, [jobs]);

  const check = async () => {
    setChecking(true);
    setError('');
    try {
      setHealth(await fetchSiteHealth());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="space-y-6">
      <Section title="Sites with failed jobs">
        {!failures.length && <Note>{jobs ? 'No failed jobs.' : 'Jobs are not loaded.'}</Note>}
        {failures.map(([domain, s]) => (
          <Row key={domain}>
            <div className="min-w-0">
              <p className="break-words font-medium">{domain}</p>
              {s.lastError && <p className="break-words text-xs text-muted-foreground">{s.lastError}</p>}
            </div>
            <span className="shrink-0 text-xs text-muted-foreground">{s.failed} of {s.all} failed</span>
          </Row>
        ))}
      </Section>
      <Section
        title="Site check"
        action={<Button type="button" size="sm" variant="outline" onClick={check} disabled={checking}>{checking ? 'Checking…' : 'Check now'}</Button>}
      >
        {error && <p role="alert" className="text-xs text-destructive">The check failed: {error}</p>}
        {!health && !error && <Note>Tries the 15 most used novel sites from the server and shows which it can read.</Note>}
        {health?.map((s) => (
          <Row key={s.domain}>
            <span className="flex min-w-0 items-center gap-2">
              <span className={`h-2 w-2 shrink-0 rounded-full ${s.ok ? 'bg-green-500' : 'bg-red-500'}`} />
              <span className="font-medium">{s.domain}</span>
            </span>
            <span className="break-words text-xs text-muted-foreground">
              {s.ok ? `Works, ${(s.ms / 1000).toFixed(1)} s` : s.blocked ? 'Blocked by the site’s bot protection' : s.error || 'Unreadable answer'}
            </span>
          </Row>
        ))}
      </Section>
    </div>
  );
}
