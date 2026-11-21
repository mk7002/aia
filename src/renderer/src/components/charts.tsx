import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { cx } from './ui';

/** 1234 → "1.2k", 4_560_000 → "4.6M". */
export function compact(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : 1)}M`;
}

/** Monotone cubic (Fritsch–Carlson) path through points: smooth, never overshoots the data. */
export function monotonePath(pts: Array<[number, number]>): string {
  const n = pts.length;
  if (n === 0) return '';
  if (n === 1) return `M${pts[0]![0]},${pts[0]![1]}`;
  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1]![0] - pts[i]![0]);
    slope.push((pts[i + 1]![1] - pts[i]![1]) / (dx[i] || 1));
  }
  const m: number[] = [slope[0]!];
  for (let i = 1; i < n - 1; i++) m.push(slope[i - 1]! * slope[i]! <= 0 ? 0 : (slope[i - 1]! + slope[i]!) / 2);
  m.push(slope[n - 2]!);
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i]! / slope[i]!;
    const b = m[i + 1]! / slope[i]!;
    const h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      m[i] = t * a * slope[i]!;
      m[i + 1] = t * b * slope[i]!;
    }
  }
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = pts[i]!;
    const [x1, y1] = pts[i + 1]!;
    const h = dx[i]! / 3;
    d += ` C${x0 + h},${y0 + m[i]! * h} ${x1 - h},${y1 - m[i + 1]! * h} ${x1},${y1}`;
  }
  return d;
}

const niceMax = (max: number) => {
  if (max <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(max));
  const f = max / mag;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
};

export interface SeriesPoint {
  key: string;
  label: string;
  value: number;
  /** Extra tooltip lines. */
  detail?: ReactNode;
}

/**
 * Single-series area chart: smooth 2px line over a soft gradient, recessive grid,
 * crosshair + tooltip on hover (keyboard: focus the chart and use ←/→).
 */
export function AreaChart({ points, height = 220, format = compact, ariaLabel, xLabelEvery = 2 }: { points: SeriesPoint[]; height?: number; format?: (n: number) => string; ariaLabel: string; xLabelEvery?: number }) {
  const id = useId().replace(/:/g, '');
  const ref = useRef<SVGSVGElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  // Draw at the real pixel width so text and strokes stay crisp at their nominal size.
  const [W, setW] = useState(760);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setW(Math.max(320, Math.round(el.clientWidth) || 760));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = height;
  const pad = { top: 14, right: 12, bottom: 28, left: 44 };
  const iw = W - pad.left - pad.right;
  const ih = H - pad.top - pad.bottom;
  const top = niceMax(Math.max(0, ...points.map((p) => p.value)));
  const x = (i: number) => pad.left + (points.length <= 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const y = (v: number) => pad.top + ih - (v / top) * ih;
  const coords = useMemo(() => points.map((p, i) => [x(i), y(p.value)] as [number, number]), [points, top, W]); // eslint-disable-line react-hooks/exhaustive-deps
  const line = monotonePath(coords);
  const area = coords.length ? `${line} L${coords.at(-1)![0]},${pad.top + ih} L${coords[0]![0]},${pad.top + ih} Z` : '';

  const pick = (clientX: number) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r || !points.length) return;
    const sx = ((clientX - r.left) / r.width) * W;
    const i = Math.round(((sx - pad.left) / iw) * (points.length - 1));
    setHover(Math.max(0, Math.min(points.length - 1, i)));
  };
  const h = hover !== null ? points[hover] : null;

  return (
    <div className="relative" data-testid="area-chart" ref={box}>
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height={H}
        className="block touch-none select-none outline-none"
        role="img"
        aria-label={ariaLabel}
        tabIndex={0}
        onMouseMove={(e) => pick(e.clientX)}
        onMouseLeave={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') setHover((v) => Math.min(points.length - 1, (v ?? -1) + 1));
          if (e.key === 'ArrowLeft') setHover((v) => Math.max(0, (v ?? points.length) - 1));
          if (e.key === 'Escape') setHover(null);
        }}
        onBlur={() => setHover(null)}
      >
        <defs>
          <linearGradient id={`fill-${id}`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.32" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`stroke-${id}`} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0%" stopColor="var(--accent)" />
            <stop offset="100%" stopColor="var(--accent-2)" />
          </linearGradient>
        </defs>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={pad.left} x2={W - pad.right} y1={y(top * f)} y2={y(top * f)} stroke="var(--border)" strokeWidth={1} strokeDasharray={f === 0 ? undefined : '3 4'} />
            <text x={pad.left - 10} y={y(top * f) + 4} textAnchor="end" fontSize={11} fill="var(--text-faint)">
              {format(top * f)}
            </text>
          </g>
        ))}
        {points.map((p, i) =>
          i % xLabelEvery === (points.length - 1) % xLabelEvery ? (
            <text key={p.key} x={x(i)} y={H - 8} textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'} fontSize={11} fill={hover === i ? 'var(--text)' : 'var(--text-faint)'}>
              {p.label}
            </text>
          ) : null,
        )}
        <path d={area} fill={`url(#fill-${id})`} className="chart-draw-fill" />
        <path d={line} fill="none" stroke={`url(#stroke-${id})`} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className="chart-draw" />
        {hover !== null && (
          <g pointerEvents="none">
            <line x1={coords[hover]![0]} x2={coords[hover]![0]} y1={pad.top} y2={pad.top + ih} stroke="var(--border-strong)" strokeWidth={1} />
            <circle cx={coords[hover]![0]} cy={coords[hover]![1]} r={5} fill="var(--accent)" stroke="var(--surface)" strokeWidth={2} />
          </g>
        )}
      </svg>
      {h && hover !== null && (
        <div
          role="tooltip"
          className="pointer-events-none absolute top-1 z-10 min-w-36 rounded-xl border border-line-strong bg-elevated/95 px-3 py-2 text-[0.8em] shadow-panel backdrop-blur"
          style={{ left: `${(coords[hover]![0] / W) * 100}%`, transform: `translateX(${hover > points.length * 0.66 ? '-105%' : hover < points.length * 0.2 ? '5%' : '-50%'})` }}
        >
          <div className="text-faint">{h.label}</div>
          <div className="text-[1.15em] font-semibold tabular-nums text-fg">{h.value.toLocaleString()} tokens</div>
          {h.detail && <div className="mt-1 space-y-0.5 tabular-nums text-muted">{h.detail}</div>}
        </div>
      )}
    </div>
  );
}

/** Tiny trend line for stat tiles (no axes; the tile's number is the headline). */
export function Sparkline({ values, width = 96, height = 30, className }: { values: number[]; width?: number; height?: number; className?: string }) {
  const id = useId().replace(/:/g, '');
  if (values.length < 2) return null;
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * (width - 4) + 2, height - 3 - (v / max) * (height - 6)] as [number, number]);
  const line = monotonePath(pts);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`sp-${id}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.25" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${pts.at(-1)![0]},${height} L${pts[0]![0]},${height} Z`} fill={`url(#sp-${id})`} />
      <path d={line} fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeLinecap="round" />
      <circle cx={pts.at(-1)![0]} cy={pts.at(-1)![1]} r={2.5} fill="var(--accent)" />
    </svg>
  );
}

/** Change vs a previous period. Token use going up isn't "bad", so it's shown neutrally (no red/green). */
export function Delta({ now, before, label }: { now: number; before: number; label: string }) {
  if (before <= 0 && now <= 0) return <span className="text-[0.78em] text-faint">No usage {label}</span>;
  if (before <= 0) return <span className="text-[0.78em] text-faint">New {label}</span>;
  const pct = Math.round(((now - before) / before) * 100);
  const Icon = pct > 0 ? ArrowUpRight : pct < 0 ? ArrowDownRight : Minus;
  return (
    <span className="inline-flex items-center gap-1 text-[0.78em] text-muted" title={`${now.toLocaleString()} vs ${before.toLocaleString()} ${label}`}>
      <span className="inline-flex items-center gap-0.5 rounded-full bg-surface-3 px-1.5 py-0.5 font-medium tabular-nums text-fg">
        <Icon className="size-3" />
        {Math.abs(pct)}%
      </span>
      {label}
    </span>
  );
}

/** Categorical slots for the token mix (validated for both themes; see docs/EXPERIENCE.md). */
export const MIX_COLORS = { input: 'var(--series-1)', output: 'var(--series-2)', cached: 'var(--series-3)' } as const;

/** Part-to-whole as one segmented bar with a labelled legend (values + share), so identity is never color-only. */
export function MixBar({ parts }: { parts: Array<{ key: string; label: string; value: number; color: string; note?: string }> }) {
  const [hover, setHover] = useState<string | null>(null);
  const total = parts.reduce((n, p) => n + p.value, 0);
  const visible = parts.filter((p) => p.value > 0);
  return (
    <div data-testid="mix-bar">
      <div className="flex h-3 w-full gap-[2px] overflow-hidden rounded-full bg-surface-3" role="img" aria-label={parts.map((p) => `${p.label} ${total ? Math.round((p.value / total) * 100) : 0}%`).join(', ')}>
        {visible.map((p) => (
          <div
            key={p.key}
            className="h-full transition-[opacity,flex-grow] duration-500 first:rounded-l-full last:rounded-r-full"
            style={{ flexGrow: p.value, background: p.color, opacity: hover && hover !== p.key ? 0.35 : 1 }}
            onMouseEnter={() => setHover(p.key)}
            onMouseLeave={() => setHover(null)}
            title={`${p.label}: ${p.value.toLocaleString()} (${Math.round((p.value / total) * 100)}%)`}
          />
        ))}
      </div>
      <ul className="mt-4 space-y-2.5">
        {parts.map((p) => (
          <li key={p.key} className={cx('flex items-center gap-2.5 text-[0.86em] transition-opacity', hover && hover !== p.key && 'opacity-50')} onMouseEnter={() => setHover(p.key)} onMouseLeave={() => setHover(null)}>
            <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: p.color }} />
            <span className="flex-1 text-muted">
              {p.label}
              {p.note && <span className="ml-1 text-faint">· {p.note}</span>}
            </span>
            <span className="tabular-nums text-fg">{compact(p.value)}</span>
            <span className="w-10 text-right tabular-nums text-faint">{total ? `${Math.round((p.value / total) * 100)}%` : '—'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Ring showing how much of something is LEFT (0–100). Status colors only near the end, with a text label. */
export function RingMeter({ left, label, sub, size = 92, caption = 'left', color: fixed }: { left: number | null; label: string; sub?: string; size?: number; caption?: string; color?: string }) {
  const r = 38;
  const len = 2 * Math.PI * r;
  const v = left === null ? 0 : Math.max(0, Math.min(100, left));
  const color = fixed ?? (left === null ? 'var(--border-strong)' : v <= 10 ? 'var(--danger)' : v <= 25 ? 'var(--warning)' : 'var(--accent)');
  return (
    <div className="flex flex-col items-center text-center" data-testid={`ring-${label}`}>
      <div className="relative" style={{ width: size, height: size }}>
        <svg viewBox="0 0 92 92" width={size} height={size} role="img" aria-label={`${label}: ${left === null ? 'unknown' : `${Math.round(v)}% ${caption}`}`}>
          <circle cx="46" cy="46" r={r} fill="none" stroke="var(--surface-3)" strokeWidth="7" />
          <circle cx="46" cy="46" r={r} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round" strokeDasharray={len} strokeDashoffset={len * (1 - v / 100)} transform="rotate(-90 46 46)" style={{ transition: 'stroke-dashoffset 900ms var(--ease-out), stroke 300ms' }} />
        </svg>
        <div className="absolute inset-0 grid place-items-center">
          <div>
            <div className="text-[1.25em] font-semibold leading-none tabular-nums text-fg">{left === null ? '—' : `${Math.round(v)}%`}</div>
            <div className="mt-0.5 text-[0.62em] uppercase tracking-wider text-faint">{caption}</div>
          </div>
        </div>
      </div>
      <div className="mt-2 text-[0.84em] font-medium text-fg">{label}</div>
      {sub && <div className="text-[0.74em] text-faint">{sub}</div>}
    </div>
  );
}

/** Horizontal ranked bars (single hue — rank by length, label + value in text ink). */
export function RankBars({ rows, onPick }: { rows: Array<{ key: string; label: string; sub?: string; value: number }>; onPick?: (key: string) => void }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-3">
      {rows.map((r) => (
        <li key={r.key}>
          <button type="button" disabled={!onPick} onClick={() => onPick?.(r.key)} className="group block w-full text-left">
            <div className="mb-1.5 flex items-baseline gap-2 text-[0.86em]">
              <span className="min-w-0 flex-1 truncate text-fg group-enabled:group-hover:text-accent" title={r.label}>
                {r.label}
                {r.sub && <span className="ml-1.5 text-faint">{r.sub}</span>}
              </span>
              <span className="tabular-nums text-muted">{compact(r.value)}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-3">
              <div className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2 transition-[width] duration-700" style={{ width: `${(r.value / max) * 100}%` }} />
            </div>
          </button>
        </li>
      ))}
    </ul>
  );
}
