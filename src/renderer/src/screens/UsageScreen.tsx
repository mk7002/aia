import { useCallback, useEffect, useMemo, useState } from 'react';
import { ai } from '../lib/assistant';
import { BarChart3, CalendarDays, Clock3, Database, Info, RefreshCw, Sigma, Zap } from 'lucide-react';
import type { TokenTotals, UsageSummary } from '@shared/types';
import { ClaudeNow } from '../components/ClaudeActivity';
import { AreaChart, compact, Delta, MIX_COLORS, MixBar, RankBars, Sparkline } from '../components/charts';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { dateTime } from '../lib/format';
import { Button, Card, cx, EmptyState, ErrorBanner, PageHeader, Segmented, Spinner } from '../components/ui';
import type { FridayErrorInfo } from '@shared/types';

export { compact };

export const totalOf = (t: TokenTotals) => t.inputTokens + t.outputTokens;
const sum = (rows: TokenTotals[]): TokenTotals =>
  rows.reduce((a, r) => ({ inputTokens: a.inputTokens + r.inputTokens, outputTokens: a.outputTokens + r.outputTokens, cacheReadTokens: a.cacheReadTokens + r.cacheReadTokens, cacheWriteTokens: a.cacheWriteTokens + r.cacheWriteTokens, calls: a.calls + r.calls }), {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    calls: 0,
  });
export const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Period comparisons derived from the 14-day series (oldest first). */
export function periodStats(daily: UsageSummary['daily']) {
  const today = daily.at(-1);
  const yesterday = daily.at(-2);
  const last7 = sum(daily.slice(-7));
  const prev7 = sum(daily.slice(-14, -7));
  return { today: today ? totalOf(today) : 0, yesterday: yesterday ? totalOf(yesterday) : 0, last7: totalOf(last7), prev7: totalOf(prev7) };
}

function KpiTile({ label, icon: Icon, value, sub, children, testId }: { label: string; icon: typeof Zap; value: string; sub: React.ReactNode; children?: React.ReactNode; testId: string }) {
  return (
    <div className="panel panel-hover rounded-2xl p-4" data-testid={testId}>
      <div className="flex items-center gap-2 text-[0.8em] text-muted">
        <span className="icon-tile size-7">
          <Icon className="size-3.5" />
        </span>
        {label}
      </div>
      <div className="mt-3 flex items-end justify-between gap-2">
        <div className="text-[1.9em] font-semibold leading-none tracking-tight tabular-nums text-fg">{value}</div>
        {children}
      </div>
      <div className="mt-2.5 min-h-5">{sub}</div>
    </div>
  );
}

function TotalsTable({ rows, first }: { rows: Array<TokenTotals & { key: string; label: string; sub?: string }>; first: string }) {
  return (
    <div className="overflow-hidden rounded-xl border border-line">
      <table className="w-full text-[0.86em]">
        <thead className="bg-surface-3/50 text-left text-[0.92em] text-muted">
          <tr>
            <th className="px-3 py-2 font-medium">{first}</th>
            <th className="px-3 py-2 text-right font-medium">Input</th>
            <th className="px-3 py-2 text-right font-medium">Output</th>
            <th className="px-3 py-2 text-right font-medium">Cached</th>
            <th className="px-3 py-2 text-right font-medium">Calls</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.key} className="hover:bg-surface-3/30">
              <td className="max-w-[260px] truncate px-3 py-1.5 text-fg" title={r.label}>
                {r.label}
                {r.sub && <span className="ml-1.5 text-faint">{r.sub}</span>}
              </td>
              <td className="px-3 py-1.5 text-right tabular-nums text-muted">{r.inputTokens.toLocaleString()}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-muted">{r.outputTokens.toLocaleString()}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-faint">{r.cacheReadTokens.toLocaleString()}</td>
              <td className="px-3 py-1.5 text-right tabular-nums text-faint">{r.calls}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Metric = 'total' | 'inputTokens' | 'outputTokens';

export function UsageScreen() {
  const { navigate, loadMessages, settings, info } = useApp();
  const [data, setData] = useState<UsageSummary | null>(null);
  const [error, setError] = useState<FridayErrorInfo | null>(null);
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const [metric, setMetric] = useState<Metric>('total');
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
  const dailyRows = useMemo(() => (data?.daily ?? []).slice().reverse().map((d) => ({ ...d, key: d.date, label: dayLabel(d.date) })), [data]);
  const points = useMemo(
    () =>
      (data?.daily ?? []).map((d) => ({
        key: d.date,
        label: dayLabel(d.date),
        value: metric === 'total' ? totalOf(d) : d[metric],
        detail: (
          <>
            <div>{d.inputTokens.toLocaleString()} input · {d.outputTokens.toLocaleString()} output</div>
            {d.cacheReadTokens > 0 && <div className="text-faint">{d.cacheReadTokens.toLocaleString()} cached reads</div>}
            <div className="text-faint">{d.calls} call{d.calls === 1 ? '' : 's'}</div>
          </>
        ),
      })),
    [data, metric],
  );

  if (error) return <div className="p-8"><ErrorBanner error={error} onRetry={() => void load()} /></div>;
  if (!data) return <div className="grid h-full place-items-center"><Spinner /></div>;
  const p = periodStats(data.daily);
  const m30 = data.last30Days;
  const cacheShare = m30.cacheReadTokens + m30.inputTokens > 0 ? Math.round((m30.cacheReadTokens / (m30.cacheReadTokens + m30.inputTokens)) * 100) : 0;
  const perCall = m30.calls ? Math.round(totalOf(m30) / m30.calls) : 0;

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        title="Usage"
        subtitle={`Claude right now, plus tokens used by ${info?.chip.name ?? 'this chip'}${data.since ? ` since ${dateTime(data.since)}` : ''}. Each memory chip keeps its own count.`}
        actions={<Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void load()}>Refresh</Button>}
      />
      <div className="stagger mx-auto max-w-[1400px] space-y-4 px-8 pb-10">
        <ClaudeNow />

        <h2 className="pt-4 text-[0.72em] font-semibold uppercase tracking-[0.14em] text-faint">Tokens</h2>
        <div className="grid grid-cols-4 gap-4">
          <KpiTile testId="usage-Today" label="Today" icon={Zap} value={compact(p.today)} sub={<Delta now={p.today} before={p.yesterday} label="vs yesterday" />}>
            <Sparkline values={data.daily.map(totalOf)} />
          </KpiTile>
          <KpiTile testId="usage-Last 7 days" label="Last 7 days" icon={CalendarDays} value={compact(p.last7)} sub={<Delta now={p.last7} before={p.prev7} label="vs previous 7 days" />}>
            <Sparkline values={data.daily.slice(-7).map(totalOf)} />
          </KpiTile>
          <KpiTile testId="usage-Last 30 days" label="Last 30 days" icon={Clock3} value={compact(totalOf(m30))} sub={<span className="text-[0.78em] text-faint">{m30.calls} calls · ~{compact(perCall)} per call</span>} />
          <KpiTile testId="usage-All time" label="All time" icon={Sigma} value={compact(totalOf(data.allTime))} sub={<span className="text-[0.78em] text-faint">{data.allTime.calls} calls{data.since ? ` since ${new Date(data.since).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : ''}</span>} />
        </div>

        <div className="grid grid-cols-12 gap-4">
          <Card
            className="col-span-12 lg:col-span-8"
            title="Tokens per day"
            subtitle="Last 14 days · hover or focus and use ← → for details"
            actions={
              <>
                {view === 'chart' && (
                  <Segmented
                    label="Metric"
                    value={metric}
                    onChange={setMetric}
                    options={[
                      { value: 'total', label: 'Total' },
                      { value: 'inputTokens', label: 'Input' },
                      { value: 'outputTokens', label: 'Output' },
                    ]}
                  />
                )}
                <Segmented label="View" value={view} onChange={setView} options={[{ value: 'chart', label: 'Chart' }, { value: 'table', label: 'Table' }]} />
              </>
            }
          >
            {data.allTime.calls === 0 ? (
              <EmptyState icon={<BarChart3 className="size-5" />} title="No usage yet">Token counts appear here after {ai()} answers its first message.</EmptyState>
            ) : view === 'table' ? (
              <TotalsTable rows={dailyRows} first="Day" />
            ) : (
              <AreaChart points={points} ariaLabel={`${metric === 'total' ? 'Total' : metric === 'inputTokens' ? 'Input' : 'Output'} tokens per day for the last 14 days`} />
            )}
          </Card>

          <Card className="col-span-12 lg:col-span-4" title="Token mix" subtitle="Last 30 days">
            {totalOf(m30) + m30.cacheReadTokens === 0 ? (
              <p className="text-[0.88em] text-faint">No usage in the last 30 days.</p>
            ) : (
              <>
                <MixBar
                  parts={[
                    { key: 'input', label: 'Input', value: m30.inputTokens, color: MIX_COLORS.input, note: 'fresh prompt' },
                    { key: 'output', label: 'Output', value: m30.outputTokens, color: MIX_COLORS.output, note: 'Claude’s replies' },
                    { key: 'cached', label: 'Cached reads', value: m30.cacheReadTokens, color: MIX_COLORS.cached, note: 'cheaper' },
                  ]}
                />
                <div className="mt-5 grid grid-cols-2 gap-3">
                  <div className="rounded-xl border border-line bg-surface-3/40 p-3">
                    <div className="flex items-center gap-1.5 text-[0.74em] text-faint">
                      <Database className="size-3" />
                      Cache hit rate
                    </div>
                    <div className="mt-1 text-[1.3em] font-semibold tabular-nums text-fg">{cacheShare}%</div>
                  </div>
                  <div className="rounded-xl border border-line bg-surface-3/40 p-3">
                    <div className="flex items-center gap-1.5 text-[0.74em] text-faint">
                      <Zap className="size-3" />
                      Model calls
                    </div>
                    <div className="mt-1 text-[1.3em] font-semibold tabular-nums text-fg">{m30.calls}</div>
                  </div>
                </div>
              </>
            )}
          </Card>

          <Card className="col-span-12 lg:col-span-6" title="By model" subtitle="All time">
            {data.byModel.length === 0 ? (
              <p className="text-[0.88em] text-faint">No usage yet.</p>
            ) : (
              <RankBars rows={data.byModel.map((m) => ({ key: `${m.provider}:${m.model}`, label: m.model, sub: m.provider === 'claude-code' ? 'via Claude Code' : 'API', value: totalOf(m) }))} />
            )}
          </Card>
          <Card className="col-span-12 lg:col-span-6" title="Top conversations" subtitle="By tokens used">
            {data.byConversation.length === 0 ? (
              <p className="text-[0.88em] text-faint">No usage yet.</p>
            ) : (
              <RankBars
                rows={data.byConversation.slice(0, 6).map((c) => ({ key: c.conversationId, label: c.title, value: totalOf(c) }))}
                onPick={(id) => {
                  navigate({ name: 'chat', conversationId: id });
                  void loadMessages(id);
                }}
              />
            )}
          </Card>
        </div>

        <p className={cx('flex items-start gap-2 px-1 text-[0.8em] text-faint')}>
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {subscription
              ? 'You’re using your Claude subscription through Claude Code: these tokens count toward the plan limits above (a 5-hour session window and a weekly window, shared with claude.ai and Claude Code).'
              : 'You’re using an Anthropic API key: usage is billed per token. Check exact costs and set spend limits in the Anthropic Console — figures here are FRIDAY’s own count, not a bill.'}{' '}
            “Cached reads” are prompt content re-read from cache, which is cheaper than fresh input.
          </span>
        </p>
      </div>
    </div>
  );
}
