import { useCallback, useEffect, useState } from 'react';
import { Plug, RefreshCw } from 'lucide-react';
import type { ConnectorStatus } from '@shared/connectors';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { ai } from '../lib/assistant';
import { Badge, Button, Card, EmptyState, Spinner, Toggle } from './ui';

const ORIGIN_LABEL: Record<ConnectorStatus['server']['origin'], string> = {
  'claude-code-user': 'Claude Code (all folders)',
  'claude-code-local': 'Claude Code (one folder)',
  project: 'Project .mcp.json',
  'claude.ai': 'claude.ai connector',
};
const STATE_TONE = {
  off: 'neutral',
  connecting: 'info',
  connected: 'success',
  error: 'danger',
  'claude-code': 'accent',
} as const;
const tilde = (p: string) => p.replace(/^\/Users\/[^/]+/, '~');

/** Settings → Connectors: reuse the MCP servers set up for Claude Code (Jira, Linear, GitHub, …). */
export function ConnectorsSection() {
  const { toast, settings } = useApp();
  const [list, setList] = useState<ConnectorStatus[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const claudeCode = settings?.ai.provider === 'claude-code';

  const load = useCallback(
    async (refresh = false) => {
      setRefreshing(refresh);
      try {
        setList(await call('connectors:list', { refresh }));
      } catch (e) {
        toast(errorInfo(e).message, 'error');
        setList([]);
      } finally {
        setRefreshing(false);
      }
    },
    [toast],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (id: string, enabled: boolean) => {
    try {
      setList(await call('connectors:setEnabled', { id, enabled }));
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  };

  return (
    <Card
      title="Connectors"
      subtitle={`External services you connected in Claude Code (claude mcp add …) or on claude.ai. ${ai()} reads from enabled ones on its own, logs every call, and always asks before anything that changes data there.`}
      actions={
        <Button
          size="sm"
          icon={<RefreshCw className="size-3.5" />}
          loading={refreshing}
          onClick={() => void load(true)}
        >
          Refresh
        </Button>
      }
    >
      {list === null ? (
        <Spinner />
      ) : list.length === 0 ? (
        <EmptyState icon={<Plug className="size-5" />} title="No connectors found">
          Add one in Terminal with <code className="font-mono">claude mcp add …</code> (for example a Jira
          server), or connect one on claude.ai, then press Refresh.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-line" data-testid="connectors">
          {list.map((c) => {
            const s = c.server;
            const needsCC = s.requires === 'claude-code' && !claudeCode;
            const reads = c.tools.filter((t) => t.access === 'read').length;
            return (
              <li key={s.id} className="py-3">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-fg">{s.name}</span>
                      <Badge>{ORIGIN_LABEL[s.origin]}</Badge>
                      <Badge tone={STATE_TONE[c.state]}>
                        {c.state === 'claude-code' ? 'via Claude Code' : c.state}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-[0.8em] text-faint">
                      {s.transport === 'claude.ai'
                        ? 'Signed in on claude.ai'
                        : `${s.transport} · ${s.display}`}
                      {s.folder ? ` · ${tilde(s.folder)}` : ''}
                      {s.envKeys.length + s.headerKeys.length
                        ? ` · uses ${[...s.envKeys, ...s.headerKeys].join(', ')} (values never shown)`
                        : ''}
                    </p>
                    {needsCC && c.enabled && (
                      <p className="mt-1 text-[0.8em] text-warning">
                        Works only when the AI provider is Claude Code (Settings → AI): the claude.ai sign-in
                        stays with Claude Code.
                      </p>
                    )}
                    {c.error && <p className="mt-1 text-[0.8em] text-danger">{c.error}</p>}
                    {c.tools.length > 0 && (
                      <button
                        type="button"
                        className="mt-1 text-[0.8em] text-accent hover:underline"
                        onClick={() => setOpen(open === s.id ? null : s.id)}
                      >
                        {c.tools.length} tools — {reads} read freely, {c.tools.length - reads} ask first
                      </button>
                    )}
                    {open === s.id && (
                      <ul className="mt-2 space-y-1 text-[0.8em]" data-testid="connector-tools">
                        {c.tools.map((t) => (
                          <li key={t.name} className="flex items-start gap-2">
                            <Badge
                              tone={
                                t.access === 'read'
                                  ? 'success'
                                  : t.access === 'destructive'
                                    ? 'danger'
                                    : 'warning'
                              }
                            >
                              {t.access === 'read'
                                ? 'read'
                                : t.access === 'destructive'
                                  ? 'destructive · asks'
                                  : 'write · asks'}
                            </Badge>
                            <span className="font-mono text-fg">{t.remoteName}</span>
                            <span className="min-w-0 flex-1 truncate text-muted">{t.description}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <Toggle
                    label={`Use ${s.name}`}
                    checked={c.enabled}
                    onChange={(v) => void toggle(s.id, v)}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-3 text-[0.78em] text-faint">
        Read tools (search, get, list…) run without asking and are logged in Activity. Anything that creates,
        updates, comments or deletes asks every time; “Always allow” is never offered for connectors.
        Engineering agents only get read tools.
      </p>
    </Card>
  );
}
