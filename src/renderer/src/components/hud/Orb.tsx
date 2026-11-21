import { memo, type CSSProperties } from 'react';

export type OrbState = 'idle' | 'thinking' | 'working' | 'waiting' | 'speaking' | 'error' | 'offline';

const STATE: Record<OrbState, { color: string; s1: string; s2: string; s3: string; label: string }> = {
  idle: { color: 'var(--accent)', s1: '40s', s2: '26s', s3: '9s', label: 'Online' },
  thinking: { color: 'var(--accent)', s1: '10s', s2: '5s', s3: '1.3s', label: 'Thinking' },
  working: { color: 'var(--accent)', s1: '14s', s2: '3.5s', s3: '0.9s', label: 'Working' },
  waiting: { color: 'var(--amber)', s1: '30s', s2: '18s', s3: '6s', label: 'Waiting for you' },
  speaking: { color: 'var(--accent)', s1: '20s', s2: '12s', s3: '4s', label: 'Speaking' },
  error: { color: 'var(--danger)', s1: '60s', s2: '40s', s3: '20s', label: 'Error' },
  offline: { color: 'var(--text-faint)', s1: '80s', s2: '60s', s3: '30s', label: 'Not connected' },
};

const TICKS = Array.from({ length: 36 }, (_, i) => i * 10);

/**
 * The assistant's "arc reactor": concentric rings whose speed and colour show the live state.
 * Purely presentational; state comes from the agent events (see useOrbState).
 */
export const Orb = memo(function Orb({ state, size = 40, label = false, className }: { state: OrbState; size?: number; label?: boolean; className?: string }) {
  const s = STATE[state];
  const style = { width: size, height: size, color: s.color, '--s1': s.s1, '--s2': s.s2, '--s3': s.s3 } as CSSProperties;
  const ringBase = 'orb-ring origin-center [transform-box:fill-box]';
  return (
    <div className={className} role="img" aria-label={`Assistant status: ${s.label}`} data-orb-state={state}>
      <svg viewBox="0 0 100 100" style={style} className="overflow-visible">
        <defs>
          <radialGradient id={`orb-core-${state}`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity={state === 'offline' ? 0.3 : 0.95} />
            <stop offset="35%" stopColor="currentColor" stopOpacity="0.9" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </radialGradient>
        </defs>
        {/* soft halo */}
        <circle cx="50" cy="50" r="49" fill="currentColor" opacity="0.06" />
        {/* tick ring */}
        <g className={ringBase} style={{ animation: 'spin var(--s1) linear infinite' }} opacity="0.55">
          {TICKS.map((a) => (
            <line key={a} x1="50" y1="2.5" x2="50" y2={a % 30 === 0 ? 7.5 : 5.5} stroke="currentColor" strokeWidth={a % 30 === 0 ? 1.4 : 0.8} transform={`rotate(${a} 50 50)`} />
          ))}
        </g>
        {/* segmented ring */}
        <g className={ringBase} style={{ animation: 'spin-rev var(--s2) linear infinite' }}>
          <circle cx="50" cy="50" r="39" fill="none" stroke="currentColor" strokeWidth="2.2" strokeDasharray="16 6.5" opacity="0.75" />
        </g>
        {/* progress arc */}
        <g className={ringBase} style={{ animation: 'spin var(--s3) linear infinite' }}>
          <circle cx="50" cy="50" r="31" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeDasharray={state === 'thinking' || state === 'working' ? '70 125' : '18 177'} opacity="0.95" />
        </g>
        <circle cx="50" cy="50" r="25" fill="none" stroke="currentColor" strokeWidth="0.8" opacity="0.4" />
        {/* core */}
        <g
          className="origin-center [transform-box:fill-box]"
          style={{
            animation: state === 'speaking' ? 'speak 0.9s ease-in-out infinite' : state === 'error' ? 'flicker 1.6s ease-in-out infinite' : 'breathe 3.2s ease-in-out infinite',
          }}
        >
          <circle cx="50" cy="50" r="21" fill={`url(#orb-core-${state})`} />
          <circle cx="50" cy="50" r="9" fill="none" stroke="#ffffff" strokeOpacity="0.55" strokeWidth="1" />
        </g>
      </svg>
      {label && <div className="mt-2 text-center hud-label" style={{ color: s.color }}>{s.label}</div>}
    </div>
  );
});
