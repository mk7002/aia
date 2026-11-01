import { useEffect, useMemo, useState } from 'react';
import { Download, FolderOpen, GitCompareArrows, Play } from 'lucide-react';
import type { ParityReport, ParityStatus } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { dateTime } from '../lib/format';
import { Badge, Button, Card, cx, EmptyState, PageHeader, Select, Spinner } from '../components/ui';

const STATUS: Record<ParityStatus, { label: string; tone: 'success' | 'accent' | 'danger' | 'warning' | 'neutral' }> = {
  equivalent: { label: 'Equivalent', tone: 'success' },
  partially_equivalent: { label: 'Partially equivalent', tone: 'accent' },
  missing_android: { label: 'Missing on Android', tone: 'danger' },
  missing_ios: { label: 'Missing on iOS', tone: 'danger' },
  behavior_differs: { label: 'Behavior differs', tone: 'warning' },
  manual_verification: { label: 'Requires manual verification', tone: 'neutral' },
};

export function ParityScreen() {
  const { toast } = useApp();
  const [androidPath, setAndroidPath] = useState('');
  const [iosPath, setIosPath] = useState('');
  const [report, setReport] = useState<ParityReport | null>(null);
  const [history, setHistory] = useState<Array<Pick<ParityReport, 'id' | 'androidPath' | 'iosPath' | 'createdAt'>>>([]);
  const [running, setRunning] = useState(false);
  const [statusFilter, setStatusFilter] = useState<ParityStatus | ''>('');
  const [kindFilter, setKindFilter] = useState('');

  useEffect(() => {
    void call('parity:list').then(setHistory);
  }, [report]);

  const rows = useMemo(() => (report?.rows ?? []).filter((r) => (!statusFilter || r.status === statusFilter) && (!kindFilter || r.kind === kindFilter)), [report, statusFilter, kindFilter]);

  const pick = async (which: 'android' | 'ios') => {
    const d = await call('app:selectDirectory', { title: which === 'android' ? 'Choose the Android SDK repository' : 'Choose the iOS SDK repository' });
    if (d) (which === 'android' ? setAndroidPath : setIosPath)(d);
  };

  const run = async () => {
    setRunning(true);
    try {
      setReport(await call('parity:run', { androidPath, iosPath }));
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="SDK Parity" subtitle="Static comparison of Android (Kotlin/Java) and iOS (Swift/Objective-C) public APIs with file:line evidence. Ask FRIDAY in chat for a deeper behavioural review of flagged rows." />
      <div className="min-h-0 flex-1 overflow-y-auto p-8">
        <div className="mx-auto max-w-[1400px] space-y-6">
          <Card>
            <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-4">
              <div>
                <p className="mb-1.5 text-[0.84em] font-medium text-muted">Android SDK repository</p>
                <Button className="w-full justify-start" icon={<FolderOpen className="size-4" />} onClick={() => void pick('android')}>
                  <span className="truncate font-mono text-[0.86em]">{androidPath || 'Choose folder…'}</span>
                </Button>
              </div>
              <div>
                <p className="mb-1.5 text-[0.84em] font-medium text-muted">iOS SDK repository</p>
                <Button className="w-full justify-start" icon={<FolderOpen className="size-4" />} onClick={() => void pick('ios')}>
                  <span className="truncate font-mono text-[0.86em]">{iosPath || 'Choose folder…'}</span>
                </Button>
              </div>
              <Button variant="primary" icon={<Play className="size-4" />} disabled={!androidPath || !iosPath} loading={running} onClick={() => void run()}>
                Analyze
              </Button>
            </div>
          </Card>

          {running && (
            <div className="flex items-center gap-2 text-muted"><Spinner /> Scanning sources and comparing public APIs…</div>
          )}

          {!report && !running && (
            history.length ? (
              <Card title="Previous reports">
                <ul className="divide-y divide-line">
                  {history.map((h) => (
                    <li key={h.id}>
                      <button type="button" className="flex w-full items-center gap-3 py-2 text-left text-[0.86em]" onClick={async () => setReport(await call('parity:get', { id: h.id }))}>
                        <GitCompareArrows className="size-4 text-faint" />
                        <span className="min-w-0 flex-1 truncate font-mono text-muted">{h.androidPath.split('/').pop()} ↔ {h.iosPath.split('/').pop()}</span>
                        <span className="text-faint">{dateTime(h.createdAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : (
              <EmptyState icon={<GitCompareArrows className="size-5" />} title="Compare two SDK repositories">Choose the Android and iOS repositories. FRIDAY extracts public classes, methods, parameters, events and constants, matches them across platforms (including aliases), and only marks a feature missing after searching the other repository.</EmptyState>
            )
          )}

          {report && (
            <>
              <div className="grid grid-cols-6 gap-3">
                {(Object.keys(STATUS) as ParityStatus[]).map((s) => (
                  <button type="button" key={s} onClick={() => setStatusFilter(statusFilter === s ? '' : s)} className={cx('rounded-xl border bg-surface p-3 text-left', statusFilter === s ? 'border-accent' : 'border-line hover:border-line-strong')}>
                    <div className="text-[0.76em] text-muted">{STATUS[s].label}</div>
                    <div className="mt-1 text-[1.4em] font-semibold tabular-nums text-fg">{report.stats.byStatus[s]}</div>
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-3">
                <p className="text-[0.84em] text-muted">
                  {report.stats.androidFiles} Android files · {report.stats.iosFiles} iOS files · {report.rows.length} features · {dateTime(report.createdAt)}
                </p>
                <Select value={kindFilter} onChange={(e) => setKindFilter(e.target.value)} className="ml-auto w-40" aria-label="Kind filter">
                  <option value="">All kinds</option>
                  {['class', 'function', 'event', 'constant'].map((k) => <option key={k} value={k}>{k}</option>)}
                </Select>
                {(['markdown', 'json', 'csv'] as const).map((f) => (
                  <Button
                    key={f}
                    size="sm"
                    icon={<Download className="size-3.5" />}
                    onClick={async () => {
                      const r = await call('parity:export', { reportId: report.id, format: f });
                      toast(`Exported ${f.toUpperCase()} to ${r.path}`, 'success');
                    }}
                  >
                    {f.toUpperCase()}
                  </Button>
                ))}
              </div>
              <div className="space-y-1 rounded-lg border border-line bg-surface-2 p-3 text-[0.8em] text-muted">
                {report.notes.map((n) => <p key={n}>• {n}</p>)}
              </div>
              <div className="overflow-x-auto rounded-xl border border-line">
                <table className="w-full text-[0.82em]">
                  <thead className="bg-surface-3 text-left text-muted">
                    <tr>
                      {['Feature', 'Android implementation', 'iOS implementation', 'Parity status', 'Evidence', 'Severity', 'Recommendation'].map((h) => (
                        <th key={h} className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line bg-surface">
                    {rows.slice(0, 500).map((r, i) => (
                      <tr key={`${r.kind}:${r.feature}:${i}`} className="align-top">
                        <td className="px-3 py-2"><div className="font-mono text-fg">{r.feature}</div><div className="text-faint">{r.kind}</div></td>
                        <td className="max-w-xs px-3 py-2">{r.android ? <><div className="truncate font-mono text-muted" title={r.android.signature}>{r.android.signature}</div><div className="font-mono text-faint">{r.android.file}:{r.android.line}</div></> : <span className="text-faint">—</span>}</td>
                        <td className="max-w-xs px-3 py-2">{r.ios ? <><div className="truncate font-mono text-muted" title={r.ios.signature}>{r.ios.signature}</div><div className="font-mono text-faint">{r.ios.file}:{r.ios.line}</div></> : <span className="text-faint">—</span>}</td>
                        <td className="px-3 py-2"><Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge><div className="mt-1 text-faint">confidence: {r.confidence}</div></td>
                        <td className="max-w-sm px-3 py-2 text-muted">{r.evidence}</td>
                        <td className="px-3 py-2"><Badge tone={r.severity === 'high' ? 'danger' : r.severity === 'medium' ? 'warning' : 'neutral'}>{r.severity}</Badge></td>
                        <td className="max-w-xs px-3 py-2 text-muted">{r.recommendation}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {rows.length > 500 && <p className="p-3 text-center text-[0.8em] text-faint">Showing 500 of {rows.length} rows — export for the full report.</p>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
