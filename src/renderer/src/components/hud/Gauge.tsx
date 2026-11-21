/** Ring gauge for a 0–100 value with a smooth transition between samples. */
export function Gauge({ value, label, detail, size = 74, warnAt = 85 }: { value: number | null; label: string; detail?: string; size?: number; warnAt?: number }) {
  const r = 30;
  const len = 2 * Math.PI * r;
  const v = value === null ? 0 : Math.max(0, Math.min(100, value));
  const color = value !== null && v >= warnAt ? 'var(--warning)' : 'var(--accent)';
  return (
    <div className="flex flex-col items-center" data-testid={`gauge-${label}`}>
      <svg viewBox="0 0 80 80" width={size} height={size} role="img" aria-label={`${label} ${value === null ? 'unavailable' : `${Math.round(v)}%`}`}>
        <circle cx="40" cy="40" r={r} fill="none" stroke="var(--border)" strokeWidth="5" />
        <circle
          cx="40"
          cy="40"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={len}
          strokeDashoffset={len * (1 - v / 100)}
          transform="rotate(-90 40 40)"
          style={{ transition: 'stroke-dashoffset 900ms var(--ease-out), stroke 300ms', filter: `drop-shadow(0 0 4px ${color})` }}
        />
        <text x="40" y="44" textAnchor="middle" fontSize="15" fontWeight="600" fill="var(--text)" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {value === null ? '—' : `${Math.round(v)}`}
          {value !== null && <tspan fontSize="9" fill="var(--text-muted)">%</tspan>}
        </text>
      </svg>
      <div className="mt-1 hud-label">{label}</div>
      {detail && <div className="text-[0.72em] tabular-nums text-faint">{detail}</div>}
    </div>
  );
}
