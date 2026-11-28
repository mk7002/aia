import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Brain,
  ExternalLink,
  GitCommit,
  MessageSquare,
  Network,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import {
  CATEGORY_LABELS,
  KNOWLEDGE_CATEGORIES,
  type EntityDetail,
  type EntityType,
  type GraphSlice,
  type KgEntity,
  type KnowledgeAnswer,
  type KnowledgeCategory,
  type KnowledgeStats,
  type ReviewFlag,
  type SourceRef,
  type TimelineBucket,
} from '@shared/knowledge';
import type { Project } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { ai } from '../lib/assistant';
import { timeAgo } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  cx,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
  Segmented,
  Select,
  Spinner,
  Textarea,
  Toggle,
} from '../components/ui';
import { GraphView, TYPE_COLOR } from '../components/knowledge/GraphView';

type Tab = 'search' | 'graph' | 'timeline' | 'records' | 'review';
const FILTER_TYPES: EntityType[] = [
  'project',
  'file',
  'class',
  'function',
  'commit',
  'task',
  'conversation',
  'decision',
  'knowledge',
  'bug',
  'feature',
  'skill',
  'history',
];
const PROVENANCE_TONE = {
  user: 'accent',
  derived: 'success',
  agent: 'info',
  extracted: 'warning',
  inferred: 'warning',
} as const;
const PROVENANCE_HINT = {
  user: 'Entered or corrected by you',
  derived: 'Copied from FRIDAY’s own records',
  agent: 'Recorded by an agent during a task',
  extracted: 'Extracted by the model — not verified',
  inferred: 'A pattern-based guess — not verified',
} as const;
const EXAMPLES = [
  'Why did we change notification handling in Android?',
  'Which files were modified when we implemented inbox support?',
  'Have we encountered this error before? NullPointerException',
  'What architectural decisions affect this module?',
  'What work was completed on this project last month?',
];
const tilde = (p: string) => p.replace(/^\/Users\/[^/]+/, '~');

export function KnowledgeScreen({ entityId }: { entityId?: string }) {
  const { toast, settings, updateSettings } = useApp();
  const [tab, setTab] = useState<Tab>(entityId ? 'graph' : 'search');
  const [stats, setStats] = useState<KnowledgeStats | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string>('');
  const [type, setType] = useState<EntityType | ''>('');
  const [since, setSince] = useState('');
  const [selected, setSelected] = useState<string | null>(entityId ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const k = settings?.knowledge;

  const loadStats = useCallback(
    () =>
      void call('knowledge:stats')
        .then(setStats)
        .catch(() => undefined),
    [],
  );
  useEffect(() => {
    loadStats();
    void call('projects:list')
      .then(setProjects)
      .catch(() => setProjects([]));
  }, [loadStats]);
  useEffect(() => {
    if (entityId) {
      setSelected(entityId);
      setTab('graph');
    }
  }, [entityId]);

  const filters = {
    projectId: projectId || undefined,
    types: type ? [type] : undefined,
    since: since ? new Date(since).toISOString() : undefined,
  };
  const run = async (label: string, fn: () => Promise<string>) => {
    setBusy(label);
    try {
      toast(await fn(), 'success');
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(null);
      loadStats();
    }
  };
  const total = stats ? Object.values(stats.entities).reduce((a, b) => a + b, 0) : 0;
  const reviewCount = stats ? Object.values(stats.review).reduce((a, b) => a + b, 0) : 0;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Knowledge"
        subtitle={`What ${ai()} knows about your projects — files, code, commits, tasks, conversations, decisions and lessons — and how they connect. Every record shows where it came from.`}
        actions={
          <>
            <Button
              size="sm"
              icon={<RefreshCw className="size-3.5" />}
              loading={busy === 'index'}
              onClick={() =>
                void run('index', async () => {
                  const r = await call('knowledge:rebuild');
                  return `Indexed ${r.files} files, ${r.commits} commits, ${r.tasks} tasks in ${(r.tookMs / 1000).toFixed(1)} s`;
                })
              }
            >
              Re-index
            </Button>
            <Button
              size="sm"
              icon={<Sparkles className="size-3.5" />}
              loading={busy === 'consolidate'}
              onClick={() =>
                void run('consolidate', async () => {
                  const r = await call('knowledge:consolidate');
                  return `Consolidated: ${r.merged} merged, ${r.duplicates + r.conflicts + r.outdated + r.undocumented} flagged for review`;
                })
              }
            >
              Consolidate
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setShowSettings(true)}>
              Settings
            </Button>
          </>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-8 pb-6">
        <div className="flex flex-wrap items-center gap-2" data-testid="knowledge-stats">
          <Segmented
            label="Knowledge view"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'search', label: 'Search' },
              { value: 'graph', label: 'Graph' },
              { value: 'timeline', label: 'Timeline' },
              { value: 'records', label: 'Records' },
              {
                value: 'review',
                label: (
                  <>Review{reviewCount > 0 && <span className="ml-1.5 text-warning">{reviewCount}</span>}</>
                ),
              },
            ]}
          />
          <div className="w-44 shrink-0">
            <Select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              aria-label="Project"
              className="h-8"
            >
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="w-36 shrink-0">
            <Select
              value={type}
              onChange={(e) => setType(e.target.value as EntityType | '')}
              aria-label="Type"
              className="h-8"
            >
              <option value="">All types</option>
              {FILTER_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
          </div>
          <label className="flex items-center gap-1.5 text-[0.8em] text-muted">
            Since
            <input
              type="date"
              value={since}
              onChange={(e) => setSince(e.target.value)}
              aria-label="Since"
              className="h-8 rounded-lg border border-line bg-surface px-2 text-fg"
            />
          </label>
          <span className="ml-auto text-[0.78em] text-faint">
            {stats
              ? `${total.toLocaleString()} records · ${stats.edges.toLocaleString()} relationships${stats.lastIndexedAt ? ` · indexed ${timeAgo(stats.lastIndexedAt)}` : ' · not indexed yet'}`
              : '…'}
          </span>
        </div>

        <div className="flex min-h-0 flex-1 gap-4">
          <div className="min-w-0 flex-1 overflow-y-auto">
            {tab === 'search' && <SearchTab filters={filters} onSelect={setSelected} />}
            {tab === 'graph' && <GraphTab rootId={selected} projectId={projectId} onSelect={setSelected} />}
            {tab === 'timeline' && <TimelineTab filters={filters} onSelect={setSelected} />}
            {tab === 'records' && <RecordsTab filters={filters} onSelect={setSelected} />}
            {tab === 'review' && <ReviewTab onSelect={setSelected} onChanged={loadStats} />}
          </div>
          {selected && (
            <EntityPanel
              id={selected}
              onSelect={setSelected}
              onClose={() => setSelected(null)}
              onChanged={loadStats}
            />
          )}
        </div>
      </div>

      <Modal open={showSettings} onClose={() => setShowSettings(false)} title="Knowledge settings">
        {k && (
          <div className="space-y-4">
            <Toggle
              label="Build and use the knowledge graph"
              description="Indexed from FRIDAY’s own records every 30 minutes; no model is used for this."
              checked={k.enabled}
              onChange={(v) => void updateSettings({ knowledge: { enabled: v } })}
            />
            <Toggle
              label="Extract knowledge from finished work"
              description="After engineering and tool-heavy tasks, ask the model for decisions, problems, solutions and lessons. Uses tokens."
              checked={k.autoExtract}
              onChange={(v) => void updateSettings({ knowledge: { autoExtract: v } })}
            />
            <Toggle
              label="Give Engineering Mode relevant knowledge"
              description="Previous decisions, similar bugs and fixes, related files — scoped to the project, within a small budget."
              checked={k.engineeringContext}
              onChange={(v) => void updateSettings({ knowledge: { engineeringContext: v } })}
            />
            <Field
              label="Retention (days)"
              hint="Low-confidence records nobody reused are archived after this. Decisions and your own records never are."
            >
              <Input
                type="number"
                min={30}
                max={3650}
                defaultValue={k.retentionDays}
                onBlur={(e) =>
                  void updateSettings({
                    knowledge: { retentionDays: Math.max(30, Math.min(3650, Number(e.target.value) || 365)) },
                  })
                }
              />
            </Field>
          </div>
        )}
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------- shared bits

function EntityRow({
  e,
  onSelect,
  extra,
}: {
  e: KgEntity;
  onSelect: (id: string) => void;
  extra?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(e.id)}
      className="panel panel-hover flex w-full items-start gap-3 rounded-xl px-3.5 py-2.5 text-left"
      data-testid="knowledge-row"
    >
      <span
        className="mt-1.5 size-2.5 shrink-0 rounded-full"
        style={{ background: TYPE_COLOR[e.type] ?? '#94a3b8' }}
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-[0.9em] font-medium text-fg">{e.name}</span>
          <Badge>{e.category ? CATEGORY_LABELS[e.category] : e.type}</Badge>
          <Badge tone={PROVENANCE_TONE[e.provenance]}>{e.provenance}</Badge>
          {e.flags.map((f) => (
            <Badge key={f} tone="warning">
              {f}
            </Badge>
          ))}
        </span>
        {e.summary && (
          <span className="mt-0.5 block truncate text-[0.8em] text-muted">{e.summary.split('\n')[0]}</span>
        )}
        {extra}
      </span>
      <span className="shrink-0 text-right text-[0.74em] text-faint">
        <span className="block tabular-nums">{Math.round(e.confidence * 100)}%</span>
        <span className="block">{timeAgo(e.observedAt)}</span>
      </span>
    </button>
  );
}

type Filters = { projectId?: string; types?: EntityType[]; since?: string };

// ---------------------------------------------------------------- tabs

function SearchTab({ filters, onSelect }: { filters: Filters; onSelect: (id: string) => void }) {
  const { navigate, loadMessages } = useApp();
  const [text, setText] = useState('');
  const [expand, setExpand] = useState(false);
  const [answer, setAnswer] = useState<KnowledgeAnswer | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = async (q = text) => {
    if (!q.trim()) return;
    setText(q);
    setLoading(true);
    setError(null);
    try {
      setAnswer(
        await call('knowledge:query', {
          text: q,
          projectId: filters.projectId,
          types: filters.types,
          since: filters.since,
          expand,
          limit: 25,
        }),
      );
    } catch (e) {
      setError(errorInfo(e).message);
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="space-y-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Ask about your projects’ history…"
            className="pl-9"
            aria-label="Ask the knowledge graph"
          />
        </div>
        <label
          className="flex items-center gap-1.5 text-[0.8em] text-muted"
          title="Ask the model for related terms (uses a few tokens)"
        >
          <input type="checkbox" checked={expand} onChange={(e) => setExpand(e.target.checked)} /> Expand with
          AI
        </label>
        <Button type="submit" variant="primary" loading={loading}>
          Ask
        </Button>
      </form>
      {error && <p className="text-[0.86em] text-danger">{error}</p>}
      {!answer && (
        <div className="flex flex-wrap gap-2" data-testid="knowledge-examples">
          {EXAMPLES.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => void ask(q)}
              className="rounded-full border border-line px-3 py-1 text-[0.8em] text-muted hover:border-line-strong hover:text-fg"
            >
              {q}
            </button>
          ))}
        </div>
      )}
      {answer && (
        <div className="space-y-3" data-testid="knowledge-answer">
          <p className="text-[0.78em] text-faint">
            {answer.intent.replace('_', ' ')} · {answer.hits.length} records
            {answer.interpreted.projectName ? ` · project ${answer.interpreted.projectName}` : ''}
            {answer.interpreted.since ? ` · since ${answer.interpreted.since.slice(0, 10)}` : ''}
            {answer.interpreted.until ? ` · until ${answer.interpreted.until.slice(0, 10)}` : ''} ·{' '}
            {answer.tookMs} ms
          </p>
          {answer.hits.length === 0 && answer.messages.length === 0 && answer.memories.length === 0 && (
            <EmptyState icon={<Search className="size-5" />} title="Nothing found">
              Try other words, a different project, or re-index.
            </EmptyState>
          )}
          <div className="space-y-1.5">
            {answer.hits.map((h) => (
              <EntityRow
                key={h.entity.id}
                e={h.entity}
                onSelect={onSelect}
                extra={
                  <span className="mt-0.5 block text-[0.72em] text-faint">
                    {h.via ? `via ${h.via.relation} from “${h.via.from}”` : h.reasons.join(', ')}
                  </span>
                }
              />
            ))}
          </div>
          {answer.messages.length > 0 && (
            <Card title="From conversations">
              <ul className="space-y-1.5 text-[0.84em]">
                {answer.messages.map((m) => (
                  <li key={m.messageId}>
                    <button
                      type="button"
                      className="text-left hover:underline"
                      onClick={() => {
                        void loadMessages(m.conversationId);
                        navigate({ name: 'chat', conversationId: m.conversationId });
                      }}
                    >
                      <span className="text-fg">{m.title}</span>{' '}
                      <span className="text-muted">— {m.snippet}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {answer.memories.length > 0 && (
            <Card title="From memory (MEMORY.md and project knowledge)">
              <ul className="space-y-1.5 text-[0.84em]">
                {answer.memories.map((m) => (
                  <li key={m.id}>
                    <span className="text-fg">{m.title}</span>{' '}
                    <span className="text-muted">— {m.snippet}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {answer.notes.map((n) => (
            <p key={n} className="text-[0.76em] text-faint">
              {n}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

function GraphTab({
  rootId,
  projectId,
  onSelect,
}: {
  rootId: string | null;
  projectId: string;
  onSelect: (id: string) => void;
}) {
  const [slice, setSlice] = useState<GraphSlice | null>(null);
  const [hidden, setHidden] = useState<Set<EntityType>>(new Set(['function', 'class']));
  const [root, setRoot] = useState<string | null>(rootId);
  const [loading, setLoading] = useState(false);
  const MAX_NODES = 220;

  // Start from the selected record, or the chosen project.
  useEffect(() => {
    if (rootId) return setRoot(rootId);
    if (!projectId) return;
    void call('knowledge:list', { types: ['project'], projectId, limit: 1 }).then(
      (r) => r.items[0] && setRoot(r.items[0].id),
    );
  }, [rootId, projectId]);
  useEffect(() => {
    if (!root) return;
    setLoading(true);
    void call('knowledge:entity', { id: root, limit: 80 })
      .then((d) => setSlice(d.graph))
      .finally(() => setLoading(false));
  }, [root]);

  const expand = async (id: string) => {
    const d = await call('knowledge:entity', { id, limit: 40 });
    setSlice((cur) => {
      if (!cur) return d.graph;
      const nodes = new Map(cur.nodes.map((n) => [n.id, n]));
      for (const n of d.graph.nodes) if (nodes.size < MAX_NODES) nodes.set(n.id, n);
      const ids = new Set(nodes.keys());
      const edges = new Map(cur.edges.map((e) => [e.id, e]));
      for (const e of d.graph.edges) if (ids.has(e.fromId) && ids.has(e.toId)) edges.set(e.id, e);
      return {
        nodes: [...nodes.values()],
        edges: [...edges.values()],
        truncated: cur.truncated || d.graph.truncated || nodes.size >= MAX_NODES,
      };
    });
  };

  if (!root)
    return (
      <EmptyState icon={<Network className="size-5" />} title="Pick a starting point">
        Choose a project above, or select any record from Search or Records to see what it is connected to.
      </EmptyState>
    );
  if (!slice || loading) return <Spinner />;
  const types = [...new Set(slice.nodes.map((n) => n.type))];
  return (
    <div className="panel flex h-full min-h-[520px] flex-col rounded-2xl p-3">
      <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[0.76em]">
        {types.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={!hidden.has(t)}
            onClick={() =>
              setHidden((h) => (h.has(t) ? new Set([...h].filter((x) => x !== t)) : new Set([...h, t])))
            }
            className={cx(
              'flex items-center gap-1 rounded-full border px-2 py-0.5',
              hidden.has(t) ? 'border-line text-faint' : 'border-line-strong text-fg',
            )}
          >
            <span className="size-2 rounded-full" style={{ background: TYPE_COLOR[t] }} />
            {t} ({slice.nodes.filter((n) => n.type === t).length})
          </button>
        ))}
        <span className="ml-auto text-faint">
          Click to inspect · double-click to expand{slice.truncated ? ' · more connections not shown' : ''} ·
          dashed = unverified
        </span>
      </div>
      <div className="min-h-0 flex-1">
        <GraphView
          slice={slice}
          selectedId={rootId}
          hidden={hidden}
          onSelect={onSelect}
          onExpand={(id) => void expand(id)}
        />
      </div>
    </div>
  );
}

function TimelineTab({ filters, onSelect }: { filters: Filters; onSelect: (id: string) => void }) {
  const [buckets, setBuckets] = useState<TimelineBucket[] | null>(null);
  const [granularity, setGranularity] = useState<'day' | 'month'>('month');
  useEffect(() => {
    void call('knowledge:timeline', { ...filters, granularity })
      .then(setBuckets)
      .catch(() => setBuckets([]));
  }, [filters.projectId, filters.types?.[0], filters.since, granularity]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!buckets) return <Spinner />;
  return (
    <div className="space-y-4" data-testid="knowledge-timeline">
      <Segmented
        label="Group by"
        value={granularity}
        onChange={setGranularity}
        options={[
          { value: 'month', label: 'Month' },
          { value: 'day', label: 'Day' },
        ]}
      />
      {buckets.length === 0 && <EmptyState icon={<History />} title="No activity in this range" />}
      {buckets.map((b) => (
        <section key={b.period}>
          <h3 className="mb-1.5 text-[0.78em] font-semibold uppercase tracking-wider text-faint">
            {b.period} · {b.items.length}
          </h3>
          <div className="space-y-1.5">
            {b.items.slice(0, 40).map((e) => (
              <EntityRow key={e.id} e={e} onSelect={onSelect} />
            ))}
            {b.items.length > 40 && (
              <p className="text-[0.76em] text-faint">…and {b.items.length - 40} more (narrow the filters)</p>
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
const History = () => <RotateCcw className="size-5" />;

function RecordsTab({ filters, onSelect }: { filters: Filters; onSelect: (id: string) => void }) {
  const [category, setCategory] = useState<KnowledgeCategory | ''>('');
  const [items, setItems] = useState<KgEntity[]>([]);
  const [total, setTotal] = useState(0);
  const [archived, setArchived] = useState(false);
  const load = useCallback(
    async (offset: number) => {
      const r = await call('knowledge:list', {
        ...filters,
        types: filters.types ?? ['knowledge', 'decision'],
        categories: category ? [category] : undefined,
        includeArchived: archived,
        limit: 50,
        offset,
      });
      setItems((cur) => (offset ? [...cur, ...r.items] : r.items));
      setTotal(r.total);
    },
    [filters.projectId, filters.types?.[0], filters.since, category, archived], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => {
    void load(0);
  }, [load]);
  return (
    <div className="space-y-2" data-testid="knowledge-records">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-48 shrink-0">
          <Select
            value={category}
            onChange={(e) => setCategory(e.target.value as KnowledgeCategory | '')}
            aria-label="Category"
            className="h-8"
          >
            <option value="">All categories</option>
            {KNOWLEDGE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </Select>
        </div>
        <label className="flex items-center gap-1.5 text-[0.8em] text-muted">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Include
          archived
        </label>
        <span className="ml-auto text-[0.78em] text-faint">{total} records</span>
      </div>
      {items.length === 0 && (
        <EmptyState icon={<Brain className="size-5" />} title="No knowledge records yet">
          They come from decisions in memory, engineering reviews, the knowledge_record tool and (if turned
          on) extraction from finished work.
        </EmptyState>
      )}
      {items.map((e) => (
        <EntityRow key={e.id} e={e} onSelect={onSelect} />
      ))}
      {items.length < total && (
        <Button size="sm" onClick={() => void load(items.length)}>
          Load more
        </Button>
      )}
    </div>
  );
}

function ReviewTab({ onSelect, onChanged }: { onSelect: (id: string) => void; onChanged: () => void }) {
  const [items, setItems] = useState<Array<{ flag: ReviewFlag; e: KgEntity }> | null>(null);
  const load = useCallback(async () => {
    const out: Array<{ flag: ReviewFlag; e: KgEntity }> = [];
    for (const flag of ['conflict', 'duplicate', 'outdated', 'undocumented'] as ReviewFlag[])
      for (const e of (await call('knowledge:list', { flagged: flag, limit: 100 })).items)
        out.push({ flag, e });
    setItems(out);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const text: Record<ReviewFlag, string> = {
    conflict: 'May conflict with another decision',
    duplicate: 'Looks like a duplicate (decisions are never merged automatically)',
    outdated: 'The files it describes no longer exist',
    undocumented: 'A decision not documented in memory or KNOWLEDGE.md',
  };
  if (!items) return <Spinner />;
  if (!items.length)
    return (
      <EmptyState icon={<Sparkles className="size-5" />} title="Nothing to review">
        Consolidation flags duplicates, conflicting or outdated decisions and undocumented ones here.
      </EmptyState>
    );
  return (
    <div className="space-y-1.5" data-testid="knowledge-review">
      {items.map(({ flag, e }) => (
        <div key={`${flag}-${e.id}`} className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <EntityRow
              e={e}
              onSelect={onSelect}
              extra={<span className="mt-0.5 block text-[0.74em] text-warning">{text[flag]}</span>}
            />
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              void call('knowledge:dismiss', { id: e.id, flag }).then(() => {
                void load();
                onChanged();
              })
            }
          >
            Dismiss
          </Button>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- details

function EntityPanel({
  id,
  onSelect,
  onClose,
  onChanged,
}: {
  id: string;
  onSelect: (id: string) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { navigate, toast, loadMessages } = useApp();
  const [d, setD] = useState<EntityDetail | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [draft, setDraft] = useState({
    name: '',
    summary: '',
    category: '' as KnowledgeCategory | '',
    confidence: 1,
  });
  const load = useCallback(
    () =>
      void call('knowledge:entity', { id, limit: 60 })
        .then(setD)
        .catch((e) => toast(errorInfo(e).message, 'error')),
    [id, toast],
  );
  useEffect(() => load(), [load]);
  const relations = useMemo(() => {
    if (!d) return [];
    const byId = new Map(d.graph.nodes.map((n) => [n.id, n]));
    return d.graph.edges
      .map((e) => ({ e, other: byId.get(e.fromId === id ? e.toId : e.fromId), outgoing: e.fromId === id }))
      .filter((x) => x.other);
  }, [d, id]);
  if (!d)
    return (
      <aside className="w-[380px] shrink-0">
        <Spinner />
      </aside>
    );
  const e = d.entity;
  const act = (fn: () => Promise<unknown>, msg: string) =>
    void fn()
      .then(() => {
        toast(msg, 'success');
        load();
        onChanged();
      })
      .catch((err) => toast(errorInfo(err).message, 'error'));

  const openSource = (s: SourceRef) => {
    if (s.type === 'conversation') {
      void loadMessages(s.ref);
      navigate({ name: 'chat', conversationId: s.ref });
    } else if (s.type === 'task') navigate({ name: 'tasks', taskId: s.ref });
    else if (s.type === 'project') navigate({ name: 'projects', projectId: s.ref });
    else if (s.type === 'memory') navigate({ name: 'memory' });
    else if (s.type === 'engineering') navigate({ name: 'engineering', sessionId: s.ref });
    else if (s.type === 'skill') navigate({ name: 'skills' });
    else if (s.type === 'file')
      void call('shortcuts:reveal', { path: s.ref }).catch((err) => toast(errorInfo(err).message, 'error'));
    else if (s.type === 'commit')
      void call('app:copy', { text: s.ref }).then(() =>
        toast(`Copied commit ${s.ref.slice(0, 7)}`, 'success'),
      );
  };

  return (
    <aside
      className="panel w-[380px] shrink-0 overflow-y-auto rounded-2xl p-4"
      aria-label="Record details"
      data-testid="knowledge-entity"
    >
      <div className="flex items-start gap-2">
        <span className="mt-1.5 size-3 shrink-0 rounded-full" style={{ background: TYPE_COLOR[e.type] }} />
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-[1.05em] font-semibold text-fg">{e.name}</h2>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <Badge>{e.category ? CATEGORY_LABELS[e.category] : e.type}</Badge>
            <Badge tone={PROVENANCE_TONE[e.provenance]}>{e.provenance}</Badge>
            {e.status !== 'active' && <Badge tone="danger">{e.status}</Badge>}
            {e.flags.map((f) => (
              <Badge key={f} tone="warning">
                {f}
              </Badge>
            ))}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-faint hover:text-fg"
          aria-label="Close details"
        >
          ✕
        </button>
      </div>
      <p className="mt-2 text-[0.78em] text-faint">{PROVENANCE_HINT[e.provenance]}</p>
      <div className="mt-3">
        <div className="flex justify-between text-[0.76em] text-muted">
          <span>Confidence</span>
          <span className="tabular-nums" data-testid="entity-confidence">
            {Math.round(e.confidence * 100)}%
          </span>
        </div>
        <div className="mt-1 h-1.5 rounded-full bg-surface-3">
          <div
            className={cx(
              'h-full rounded-full',
              e.confidence >= 0.9 ? 'bg-success' : e.confidence >= 0.6 ? 'bg-accent' : 'bg-warning',
            )}
            style={{ width: `${e.confidence * 100}%` }}
          />
        </div>
      </div>
      {e.summary && <p className="mt-3 whitespace-pre-wrap text-[0.86em] text-muted">{e.summary}</p>}
      <p className="mt-2 text-[0.76em] text-faint">
        Observed {new Date(e.observedAt).toLocaleString()} · updated {timeAgo(e.updatedAt)}
      </p>

      <div className="mt-3 flex flex-wrap gap-1.5">
        <Button
          size="sm"
          icon={<Pencil className="size-3.5" />}
          onClick={() => {
            setDraft({
              name: e.name,
              summary: e.summary,
              category: e.category ?? '',
              confidence: e.confidence,
            });
            setEditing(true);
          }}
        >
          Edit
        </Button>
        {e.status === 'active' ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<Trash2 className="size-3.5" />}
            onClick={() => setConfirmDelete(true)}
          >
            Delete
          </Button>
        ) : null}
        {(e.type === 'knowledge' || e.type === 'decision') &&
          !e.props.memoryId &&
          e.sources[0]?.type !== 'memory' && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Save className="size-3.5" />}
              onClick={() => act(() => call('knowledge:promote', { id }), 'Saved to memory')}
            >
              Save to memory
            </Button>
          )}
        {(e.type === 'conversation' || e.type === 'task') && (
          <Button
            size="sm"
            variant="ghost"
            icon={<Wand2 className="size-3.5" />}
            onClick={() =>
              act(async () => {
                const r = await call(
                  'knowledge:extract',
                  e.type === 'task' ? { taskId: e.key, force: true } : { conversationId: e.key, force: true },
                );
                toast(`Extracted ${r.recorded} new, ${r.merged} merged`, 'success');
              }, 'Extraction finished')
            }
          >
            Extract knowledge
          </Button>
        )}
      </div>

      <h3 className="mt-4 text-[0.72em] font-semibold uppercase tracking-wider text-faint">
        Sources ({e.sources.length})
      </h3>
      <ul className="mt-1 space-y-1" data-testid="entity-sources">
        {e.sources.map((s, i) => (
          <li key={i}>
            <button
              type="button"
              onClick={() => openSource(s)}
              className="flex w-full items-center gap-1.5 text-left text-[0.82em] text-muted hover:text-fg"
            >
              {s.type === 'commit' ? (
                <GitCommit className="size-3.5" />
              ) : s.type === 'conversation' ? (
                <MessageSquare className="size-3.5" />
              ) : (
                <ExternalLink className="size-3.5" />
              )}
              <span className="text-faint">{s.type}</span>
              <span className="truncate">{s.label ?? (s.type === 'file' ? tilde(s.ref) : s.ref)}</span>
            </button>
          </li>
        ))}
      </ul>

      <h3 className="mt-4 text-[0.72em] font-semibold uppercase tracking-wider text-faint">
        Relationships ({relations.length}
        {d.graph.truncated ? '+' : ''})
      </h3>
      <ul className="mt-1 space-y-1" data-testid="entity-relations">
        {relations.slice(0, 40).map(({ e: edge, other, outgoing }) => (
          <li key={edge.id}>
            <button
              type="button"
              onClick={() => onSelect(other!.id)}
              className="flex w-full items-center gap-1.5 text-left text-[0.8em] hover:text-fg"
            >
              <span className="shrink-0 font-mono text-[0.86em] text-faint">
                {outgoing ? '→' : '←'} {edge.type}
              </span>
              <span className="truncate text-muted">{other!.name}</span>
              {edge.provenance !== 'derived' && (
                <span className="shrink-0 text-[0.86em] text-warning">
                  {Math.round(edge.confidence * 100)}%
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>

      {d.versions.length > 0 && (
        <>
          <h3 className="mt-4 text-[0.72em] font-semibold uppercase tracking-wider text-faint">
            History ({d.versions.length})
          </h3>
          <ul className="mt-1 space-y-1" data-testid="entity-versions">
            {d.versions.map((v) => (
              <li key={v.id} className="flex items-center gap-2 text-[0.8em] text-muted">
                <span className="text-fg">{v.reason}</span> by {v.actor} · {timeAgo(v.createdAt)}
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  icon={<RotateCcw className="size-3" />}
                  onClick={() => act(() => call('knowledge:restore', { versionId: v.id }), 'Restored')}
                >
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}

      <Modal
        open={editing}
        onClose={() => setEditing(false)}
        title="Correct this record"
        footer={
          <>
            <Button onClick={() => setEditing(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                setEditing(false);
                act(
                  () =>
                    call('knowledge:update', {
                      id,
                      name: draft.name,
                      summary: draft.summary,
                      category: draft.category || null,
                      confidence: draft.confidence,
                    }),
                  'Saved — marked as corrected by you',
                );
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Title">
            <Input value={draft.name} onChange={(ev) => setDraft({ ...draft, name: ev.target.value })} />
          </Field>
          <Field label="Details">
            <Textarea
              rows={4}
              value={draft.summary}
              onChange={(ev) => setDraft({ ...draft, summary: ev.target.value })}
            />
          </Field>
          <Field label="Category">
            <Select
              value={draft.category}
              onChange={(ev) => setDraft({ ...draft, category: ev.target.value as KnowledgeCategory | '' })}
            >
              <option value="">None</option>
              {KNOWLEDGE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={`Confidence: ${Math.round(draft.confidence * 100)}%`}>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={draft.confidence}
              onChange={(ev) => setDraft({ ...draft, confidence: Number(ev.target.value) })}
              className="w-full"
              aria-label="Confidence"
            />
          </Field>
          <p className="text-[0.78em] text-faint">
            The previous version is kept and can be restored. Automatic indexing never overwrites your
            corrections.
          </p>
        </div>
      </Modal>
      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete this record?"
        footer={
          <>
            <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmDelete(false);
                act(() => call('knowledge:delete', { id }), 'Deleted (restorable from its history)');
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        <p className="text-[0.9em] text-muted">
          It disappears from search, the graph and {ai()}’s context, but stays in its history so you can
          restore it. Memories in MEMORY.md are not affected.
        </p>
      </Modal>
    </aside>
  );
}
