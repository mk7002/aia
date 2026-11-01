import { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, RefreshCw, Table2 } from 'lucide-react';
import type { TokenTotals, UsageSummary } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { dateTime } from '../lib/format';
import { Button, Card, EmptyState, ErrorBanner, PageHeader, Spinner } from '../components/ui';
import type { FridayErrorInfo } from '@shared/types';

/** 1234 → "1.2k", 4_560_000 → "4.6M". */
export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : 1)}M`;
}

const total = (t: TokenTotals) => t.inputTokens + t.outputTokens;

function StatTile({ label, t }: { label: string; t: TokenTotals }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4" data-testid={`usage-${label}`}>
      <div className="text-[0.8em] text-muted">{label}</div>
      <div className="mt-1.5 text-[1.7em] font-semibold tabular-nums text-fg">{compact(total(t))}</div>
      <div className="mt-1 text-[0.76em] tabular-nums text-faint">
        {compact(t.inputTokens)} in · {compact(t.outputTokens)} out{t.cacheReadTokens ? ` · ${compact(t.cacheReadTokens)} cached` : ''} · {t.calls} call{t.calls === 1 ? '' : 's'}
      </div>
    </div>
  );
}

/** Single-series bar chart of daily tokens (input + output), hover for the breakdown. */
function DailyChart({ daily }: { daily: UsageSummary['daily'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 720;
  const H = 200;
  const pad = { top: 12, right: 8, bottom: 26, left: 44 };
  const innerW = W - pad.left - pad.right;
  const innerH = H - pad.top - pad.bottom;
  const max = Math.max(1, ...daily.map(total));
  // Round the axis maximum to a tidy value.
  const magnitude = 10 ** Math.floor(Math.log10(max));
  const niceMax = Math.ceil(max / magnitude) * magnitude;
  const slot = innerW / daily.length;
  const barW = Math.min(28, slot - 2); // ≥2px gap between bars
  const y = (v: number) => pad.top + innerH - (v / niceMax) * innerH;
  const label = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Tokens per day for the last 14 days">
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={pad.left} x2={W - pad.right} y1={y(niceMax * f)} y2={y(niceMax * f)} stroke="var(--border)" strokeWidth={1} />
            <text x={pad.left - 8} y={y(niceMax * f) + 4} textAnchor="end" fontSize={11} fill="var(--text-faint)">
              {compact(niceMax * f)}
            </text>
          </g>
        ))}
        {daily.map((d, i) => {
          const v = total(d);
          const h = Math.max(v > 0 ? 2 : 0, (v / niceMax) * innerH);
          const x = pad.left + i * slot + (slot - barW) / 2;
          const top = pad.top + innerH - h;
          const r = Math.min(4, h, barW / 2);
          // Rounded data end, square at the baseline.
          const path = h > 0 ? `M${x},${pad.top + innerH} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${pad.top + innerH} Z` : '';
          return (
            <g key={d.date} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={pad.left + i * slot} y={pad.top} width={slot} height={innerH} fill="transparent" />
              {path && <path d={path} fill="var(--accent)" opacity={hover === null || hover === i ? 1 : 0.45} />}
              {(i % 2 === 1 || daily.length <= 7) && (
                <text x={pad.left + i * slot + slot / 2} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--text-faint)">
                  {label(d.date)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && daily[hover] && (
        <div
          className="pointer-events-none absolute top-0 z-10 rounded-lg border border-line-strong bg-elevated px-3 py-2 text-[0.8em] shadow-panel"
          style={{ left: `${((pad.left + hover * slot + slot / 2) / W) * 100}%`, transform: 'translateX(-50%)' }}
          role="tooltip"
        >
          <div className="font-medium text-fg">{label(daily[hover].date)}</div>
          <div className="tabular-nums text-muted">{total(daily[hover]).toLocaleString()} tokens</div>
          <div className="tabular-nums text-faint">
            {daily[hover].inputTokens.toLocaleString()} in · {daily[hover].outputTokens.toLocaleString()} out
          </div>
          {daily[hover].cacheReadTokens > 0 && <div className="tabular-nums text-faint">{daily[hover].cacheReadTokens.toLocaleString()} cached reads</div>}
          <div className="text-faint">{daily[hover].calls} call{daily[hover].calls === 1 ? '' : 's'}</div>
        </div>
      )}
    </div>
  );
}

function TotalsTable({ rows, first }: { rows: Array<TokenTotals & { key: string; label: string; sub?: string }>; first: string }) {
  return (
    <table className="w-full text-[0.86em]">
      <thead className="text-left text-muted">
        <tr>
          <th className="pb-2 font-medium">{first}</th>
          <th className="pb-2 pl-4 text-right font-medium">Input</th>
          <th className="pb-2 pl-4 text-right font-medium">Output</th>
          <th className="pb-2 pl-4 text-right font-medium">Cached</th>
          <th className="pb-2 pl-4 text-right font-medium">Calls</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {rows.map((r) => (
          <tr key={r.key}>
            <td className="max-w-[260px] truncate py-1.5 text-fg" title={r.label}>
              {r.label}
              {r.sub && <span className="ml-1.5 text-faint">{r.sub}</span>}
            </td>
            <td className="py-1.5 pl-4 text-right tabular-nums text-muted">{r.inputTokens.toLocaleString()}</td>
            <td className="py-1.5 pl-4 text-right tabular-nums text-muted">{r.outputTokens.toLocaleString()}</td>
            <td className="py-1.5 pl-4 text-right tabular-nums text-faint">{r.cacheReadTokens.toLocaleString()}</td>
            <td className="py-1.5 pl-4 text-right tabular-nums text-faint">{r.calls}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function UsageScreen() {
  const { navigate, loadMessages, settings, info } = useApp();
  const [data, setData] = useState<UsageSummary | null>(null);
  const [error, setError] = useState<FridayErrorInfo | null>(null);
  const [asTable, setAsTable] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await call('usage:summary'));
      setError(null);
    } catch (e) {
      setError(errorInfo(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const subscription = settings?.ai.provider === 'claude-code';
  const dailyRows = useMemo(() => (data?.daily ?? []).slice().reverse().map((d) => ({ ...d, key: d.date, label: d.date })), [data]);

  if (error) return <div className="p-8"><ErrorBanner error={error} onRetry={() => void load()} /></div>;
  if (!data) return <div className="p-8"><Spinner /></div>;

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        title="Token usage"
        subtitle={`Tokens used by ${info?.chip.name ?? 'this chip'}, recorded from every model response${data.since ? ` since ${dateTime(data.since)}` : ''}. Each memory chip keeps its own count.`}
        actions={<Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void load()}>Refresh</Button>}
      />
      <div className="mx-auto max-w-5xl space-y-6 p-8">
        <div className="grid grid-cols-4 gap-3">
          <StatTile label="Today" t={data.today} />
          <StatTile label="Last 7 days" t={data.last7Days} />
          <StatTile label="Last 30 days" t={data.last30Days} />
          <StatTile label="All time" t={data.allTime} />
        </div>

        <p className="rounded-lg border border-line bg-surface-2 p-3 text-[0.84em] text-muted">
          {subscription
            ? 'You are using your Claude subscription through Claude Code: these tokens count toward your plan’s usage limits, which reset on a rolling window. Claude Code does not report how much of the limit remains — when it is reached FRIDAY shows a “usage limit reached” message.'
            : 'You are using an Anthropic API key: API usage is billed per token. Check exact costs and set spend limits in the Anthropic Console — figures here are FRIDAY’s own count of tokens, not a bill.'}{' '}
          “Cached” tokens are prompt content re-read from cache, which is cheaper than fresh input.
        </p>

        <Card
          title="Tokens per day (last 14 days)"
          actions={
            <Button size="sm" variant="ghost" icon={asTable ? <BarChart3 className="size-3.5" /> : <Table2 className="size-3.5" />} onClick={() => setAsTable(!asTable)}>
              {asTable ? 'Chart' : 'Table'}
            </Button>
          }
        >
          {data.allTime.calls === 0 ? (
            <EmptyState icon={<BarChart3 className="size-5" />} title="No usage yet">Token counts appear here after FRIDAY answers its first message.</EmptyState>
          ) : asTable ? (
            <TotalsTable rows={dailyRows} first="Day" />
          ) : (
            <DailyChart daily={data.daily} />
          )}
        </Card>

        <div className="grid grid-cols-2 gap-6">
          <Card title="By model">
            {data.byModel.length === 0 ? (
              <p className="text-[0.88em] text-faint">No usage yet.</p>
            ) : (
              <TotalsTable rows={data.byModel.map((m) => ({ ...m, key: `${m.provider}:${m.model}`, label: m.model, sub: m.provider === 'claude-code' ? 'via Claude Code' : 'API' }))} first="Model" />
            )}
          </Card>
          <Card title="Top conversations">
            {data.byConversation.length === 0 ? (
              <p className="text-[0.88em] text-faint">No usage yet.</p>
            ) : (
              <ul className="divide-y divide-line text-[0.86em]">
                {data.byConversation.map((c) => (
                  <li key={c.conversationId}>
                    <button type="button" className="flex w-full items-center gap-3 py-1.5 text-left hover:text-accent" onClick={() => (navigate({ name: 'chat', conversationId: c.conversationId }), void loadMessages(c.conversationId))}>
                      <span className="min-w-0 flex-1 truncate text-fg">{c.title}</span>
                      <span className="tabular-nums text-muted">{compact(total(c))}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
