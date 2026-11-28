import { useEffect, useMemo, useRef, useState } from 'react';
import type { EntityType, GraphSlice, KgEdge, KgEntity } from '@shared/knowledge';

/** Colour per entity type (categorical, fixed order — never cycled). */
export const TYPE_COLOR: Partial<Record<EntityType, string>> = {
  project: '#22d3ee',
  repository: '#38bdf8',
  file: '#94a3b8',
  function: '#a3e635',
  class: '#84cc16',
  commit: '#f59e0b',
  task: '#60a5fa',
  conversation: '#c084fc',
  decision: '#f472b6',
  knowledge: '#34d399',
  bug: '#f87171',
  feature: '#fbbf24',
  skill: '#2dd4bf',
  history: '#e2e8f0',
};

interface Node {
  e: KgEntity;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

/**
 * A small force-directed graph (no dependencies). It only ever holds what has been loaded —
 * the selected record's neighbourhood plus nodes the user expanded — so it stays responsive no
 * matter how large the whole graph is.
 */
export function GraphView({
  slice,
  selectedId,
  hidden,
  onSelect,
  onExpand,
}: {
  slice: GraphSlice;
  selectedId: string | null;
  hidden: Set<EntityType>;
  onSelect: (id: string) => void;
  onExpand: (id: string) => void;
}) {
  const W = 900;
  const H = 560;
  const positions = useRef(new Map<string, { x: number; y: number }>());
  const [hover, setHover] = useState<string | null>(null);

  const { nodes, edges } = useMemo(() => {
    const visible = slice.nodes.filter((n) => !hidden.has(n.type));
    const ids = new Set(visible.map((n) => n.id));
    const es = slice.edges.filter((e) => ids.has(e.fromId) && ids.has(e.toId));
    // Keep previous positions so expanding doesn't reshuffle the whole picture.
    const ns: Node[] = visible.map((e, i) => {
      const p = positions.current.get(e.id);
      const a = (i / Math.max(1, visible.length)) * Math.PI * 2;
      return { e, x: p?.x ?? W / 2 + Math.cos(a) * 180, y: p?.y ?? H / 2 + Math.sin(a) * 180, vx: 0, vy: 0 };
    });
    layout(ns, es, W, H, selectedId);
    for (const n of ns) positions.current.set(n.e.id, { x: n.x, y: n.y });
    return { nodes: ns, edges: es };
  }, [slice, hidden, selectedId]);

  useEffect(() => {
    if (positions.current.size > 2000) positions.current.clear();
  }, [slice]);

  const byId = new Map(nodes.map((n) => [n.e.id, n]));
  const focus = hover ?? selectedId;
  const near = new Set(
    focus ? edges.flatMap((e) => (e.fromId === focus || e.toId === focus ? [e.fromId, e.toId] : [])) : [],
  );

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-full w-full select-none"
      role="img"
      aria-label={`Knowledge graph: ${nodes.length} records, ${edges.length} relationships`}
      data-testid="knowledge-graph"
    >
      <g>
        {edges.map((e) => {
          const a = byId.get(e.fromId)!;
          const b = byId.get(e.toId)!;
          const lit = focus && (e.fromId === focus || e.toId === focus);
          return (
            <line
              key={e.id}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke={lit ? 'var(--accent)' : 'var(--border-strong)'}
              strokeWidth={lit ? 1.6 : 1}
              strokeDasharray={
                e.provenance === 'inferred' || e.provenance === 'extracted' ? '4 3' : undefined
              }
              opacity={focus && !lit ? 0.25 : 0.8}
            >
              <title>{`${e.type} · ${e.provenance} · confidence ${e.confidence.toFixed(2)}`}</title>
            </line>
          );
        })}
      </g>
      <g>
        {nodes.map((n) => {
          const selected = n.e.id === selectedId;
          const dim = focus && n.e.id !== focus && !near.has(n.e.id);
          const r = n.e.type === 'project' ? 12 : selected ? 10 : 7;
          return (
            <g
              key={n.e.id}
              transform={`translate(${n.x},${n.y})`}
              className="cursor-pointer"
              opacity={dim ? 0.3 : 1}
              onClick={() => onSelect(n.e.id)}
              onDoubleClick={() => onExpand(n.e.id)}
              onMouseEnter={() => setHover(n.e.id)}
              onMouseLeave={() => setHover(null)}
              role="button"
              aria-label={`${n.e.type}: ${n.e.name}`}
              data-testid="graph-node"
            >
              <circle r={r + 5} fill="transparent" />
              <circle
                r={r}
                fill={TYPE_COLOR[n.e.type] ?? '#94a3b8'}
                stroke={selected ? 'var(--text)' : 'var(--bg)'}
                strokeWidth={selected ? 2.5 : 2}
              />
              {(selected || n.e.type === 'project' || hover === n.e.id || nodes.length <= 25) && (
                <text
                  y={-r - 6}
                  textAnchor="middle"
                  fontSize="11"
                  fill="var(--text)"
                  style={{ paintOrder: 'stroke', stroke: 'var(--bg)', strokeWidth: 3 }}
                >
                  {n.e.name.length > 28 ? `${n.e.name.slice(0, 27)}…` : n.e.name}
                </text>
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
}

/** Spring-electric layout, a fixed number of iterations (bounded work, deterministic). */
function layout(ns: Node[], es: KgEdge[], W: number, H: number, pinId: string | null) {
  const idx = new Map(ns.map((n, i) => [n.e.id, i]));
  const k = Math.sqrt((W * H) / Math.max(1, ns.length)) * 0.55;
  for (let it = 0; it < 220; it++) {
    const t = 1 - it / 220;
    for (let i = 0; i < ns.length; i++) {
      const a = ns[i]!;
      for (let j = i + 1; j < ns.length; j++) {
        const b = ns[j]!;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        const d2 = dx * dx + dy * dy || 0.01;
        const f = (k * k) / d2;
        dx *= f;
        dy *= f;
        a.vx += dx;
        a.vy += dy;
        b.vx -= dx;
        b.vy -= dy;
      }
    }
    for (const e of es) {
      const a = ns[idx.get(e.fromId)!]!;
      const b = ns[idx.get(e.toId)!]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const f = (d - k) / d / 2;
      a.vx += dx * f;
      a.vy += dy * f;
      b.vx -= dx * f;
      b.vy -= dy * f;
    }
    for (const n of ns) {
      if (n.e.id === pinId) {
        n.x += (W / 2 - n.x) * 0.2;
        n.y += (H / 2 - n.y) * 0.2;
      } else {
        const v = Math.sqrt(n.vx * n.vx + n.vy * n.vy) || 1;
        const step = Math.min(v, 30 * t + 1);
        n.x += (n.vx / v) * step;
        n.y += (n.vy / v) * step;
      }
      n.x = Math.max(90, Math.min(W - 90, n.x)); // room for labels
      n.y = Math.max(30, Math.min(H - 30, n.y));
      n.vx = 0;
      n.vy = 0;
    }
  }
}
