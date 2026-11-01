import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import type { ActivityCategory, ActivityLog, LogLevel } from '@shared/types';
import { useApp } from '../state/store';
import { call } from '../lib/api';
import { dateTime } from '../lib/format';
import { Badge, Button, Collapsible, EmptyState, Input, PageHeader, Select, Spinner } from '../components/ui';

const CATEGORIES: ActivityCategory[] = ['provider', 'tool', 'file', 'permission', 'approval', 'project', 'memory', 'task', 'backup', 'system'];
const PAGE = 100;

export function ActivityScreen() {
  const { toast, navigate } = useApp();
  const [rows, setRows] = useState<ActivityLog[] | null>(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<ActivityCategory | ''>('');
  const [level, setLevel] = useState<LogLevel | ''>('');
  const [hasMore, setHasMore] = useState(false);

  const query = useCallback(() => ({ search: search || undefined, category: category || undefined, level: level || undefined }), [search, category, level]);

  const load = useCallback(async () => {
    const r = await call('activity:list', { ...query(), limit: PAGE });
    setRows(r);
    setHasMore(r.length === PAGE);
  }, [query]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 200);
    return () => clearTimeout(t);
  }, [load]);

  const more = async () => {
    if (!rows?.length) return;
    const r = await call('activity:list', { ...query(), limit: PAGE, before: rows[rows.length - 1]!.createdAt });
    setRows([...rows, ...r]);
    setHasMore(r.length === PAGE);
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Activity"
        subtitle="Audit log of provider calls, tool executions, file changes, permission decisions and errors. Secrets are redacted before anything is written."
        actions={
          <>
            <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void load()}>Refresh</Button>
            <Button
              size="sm"
              icon={<Download className="size-3.5" />}
              onClick={async () => {
                const r = await call('activity:export', query());
                toast(`Exported to ${r.path}`, 'success');
              }}
            >
              Export
            </Button>
          </>
        }
      />
      <div className="flex items-center gap-3 border-b border-line px-8 py-3">
        <Input placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-sm" aria-label="Search activity" />
        <Select value={category} onChange={(e) => setCategory(e.target.value as ActivityCategory | '')} className="w-44" aria-label="Category">
          <option value="">All categories</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>
        <Select value={level} onChange={(e) => setLevel(e.target.value as LogLevel | '')} className="w-36" aria-label="Level">
          <option value="">All levels</option>
          <option value="info">info</option>
          <option value="warn">warn</option>
          <option value="error">error</option>
        </Select>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-4">
        {!rows ? (
          <Spinner />
        ) : rows.length === 0 ? (
          <EmptyState title="No activity matches" />
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
            {rows.map((r) => (
              <li key={r.id} className="px-4 py-2.5">
                <Collapsible
                  title={
                    <span className="flex items-center gap-3">
                      <span className="w-36 shrink-0 text-[0.92em] tabular-nums text-faint">{dateTime(r.createdAt)}</span>
                      <Badge tone={r.level === 'error' ? 'danger' : r.level === 'warn' ? 'warning' : 'neutral'}>{r.level}</Badge>
                      <Badge>{r.category}</Badge>
                      <span className="min-w-0 flex-1 truncate text-fg">{r.summary}</span>
                    </span>
                  }
                >
                  <div className="space-y-1.5 pl-40">
                    <p className="font-mono text-[0.78em] text-faint">{r.action}</p>
                    {r.taskId && <button type="button" className="text-[0.8em] text-accent" onClick={() => navigate({ name: 'tasks', taskId: r.taskId! })}>Task {r.taskId.slice(-8)} →</button>}
                    {r.details != null && <pre className="max-h-60 overflow-auto rounded-md bg-surface-3 p-2 font-mono text-[0.76em] text-muted whitespace-pre-wrap">{JSON.stringify(r.details, null, 2)}</pre>}
                  </div>
                </Collapsible>
              </li>
            ))}
          </ul>
        )}
        {hasMore && (
          <div className="py-4 text-center">
            <Button size="sm" variant="ghost" onClick={() => void more()}>Load older</Button>
          </div>
        )}
      </div>
    </div>
  );
}
