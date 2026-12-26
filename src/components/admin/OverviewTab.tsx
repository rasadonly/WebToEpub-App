import { useEffect, useState } from 'react';
import { Power } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { AdminSnapshot, BackendStatus, backendStatuses, isBackendEnabled, restartBackend, setBackendEnabled } from '@/utils/backend';
import { Note, Row, Section, duration } from './shared';

function Figure({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-lg font-semibold">{value}</dd>
    </div>
  );
}

export function OverviewTab({ snapshot }: { snapshot: AdminSnapshot | null }) {
  const [status, setStatus] = useState<BackendStatus | null>(null);
  const [serverOn, setServerOn] = useState(isBackendEnabled);
  const [restarting, setRestarting] = useState(false);
  const { toast } = useToast();

  // Checked again whenever a new job list arrives.
  useEffect(() => {
    let alive = true;
    backendStatuses().then(([s]) => { if (alive) setStatus(s); });
    return () => { alive = false; };
  }, [snapshot]);

  const restart = async () => {
    if (!window.confirm('Restart the server? It will be unavailable for about a minute. Running jobs continue afterwards.')) return;
    setRestarting(true);
    try {
      await restartBackend();
      toast({ title: 'The server is restarting. Give it a minute.' });
    } catch (e) {
      toast({ title: 'Could not restart the server', description: (e as Error).message, variant: 'destructive' });
    } finally {
      setRestarting(false);
    }
  };

  const totals = snapshot?.telemetryTotals?.jobs || {};
  return (
    <div className="space-y-6">
      <Section title="Server">
        <Row>
          <span className="flex items-center gap-2">
            <span className={`h-2 w-2 shrink-0 rounded-full ${!status ? 'bg-muted-foreground' : status.up ? 'bg-green-500' : 'bg-red-500'}`} />
            <span className="font-medium">{status?.name || 'Server'}</span>
            <span className="text-muted-foreground">{!status ? 'Checking…' : status.up ? 'Online' : 'Not reachable'}</span>
          </span>
          <Button type="button" size="sm" variant="outline" disabled={restarting} onClick={restart} className="w-fit">
            <Power className="mr-1 h-3.5 w-3.5" />
            Restart
          </Button>
        </Row>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Figure label="Running now" value={status?.up ? status.runningJobs : '–'} />
          <Figure label="Waiting" value={status?.up ? status.queuedJobs : '–'} />
          <Figure label="Up for" value={snapshot?.server ? duration(snapshot.server.uptime) : '–'} />
          <Figure label="Memory" value={snapshot?.server ? `${snapshot.server.memoryMb} MB` : '–'} />
        </dl>
      </Section>

      <Section title="Jobs since the last restart">
        <dl className="grid grid-cols-3 gap-2">
          <Figure label="Finished" value={(totals.done || 0) + (totals.done_with_errors || 0)} />
          <Figure label="Failed" value={totals.error || 0} />
          <Figure label="Cancelled" value={totals.cancelled || 0} />
        </dl>
      </Section>

      <Section title="This browser">
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
          <div className="space-y-1">
            <Label htmlFor="use-server">Convert on the server</Label>
            <Note>Conversions keep going after the page is closed. When off, this browser does the work. Other visitors are not affected.</Note>
          </div>
          <Switch
            id="use-server"
            checked={serverOn}
            onCheckedChange={(on) => {
              setServerOn(on);
              setBackendEnabled(on);
            }}
          />
        </div>
      </Section>
    </div>
  );
}
