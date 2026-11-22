import { useEffect, useState } from 'react';
import { useApp } from '../../state/store';
import { call } from '../../lib/api';
import { Orb } from './Orb';

const KEY = 'friday.boot.';

/**
 * Chip boot sequence shown once per session per chip (and after loading another chip).
 * The lines report real state (memory count, skills, link), not decoration. Click or Esc skips.
 */
export function BootSequence() {
  const { info, settings, provider } = useApp();
  const chip = info?.chip;
  const motion = settings?.experience.animations ?? 'full';
  const [lines, setLines] = useState<string[]>([]);
  const [shown, setShown] = useState(0);
  const [done, setDone] = useState(() => {
    try {
      return !chip || sessionStorage.getItem(KEY + chip.id) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (!chip || !settings || !provider) return;
    if (!settings.experience.bootSequence || motion === 'off' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setDone(true);
      return;
    }
    let cancelled = false;
    void (async () => {
      const [memories, skills] = await Promise.all([call('memory:list', {}).catch(() => []), call('skills:list', {}).catch(() => [])]);
      if (cancelled) return;
      const link = !provider.configured ? 'offline — configure in Settings' : provider.provider === 'claude-code' ? 'Claude subscription · Claude Code' : 'Anthropic API';
      setLines([
        `Loading memory chip … ${chip.name.toUpperCase()}`,
        `Personality matrix … SOUL.md`,
        `Long-term memory … ${memories.length} entr${memories.length === 1 ? 'y' : 'ies'}`,
        `Skills … ${skills.filter((s) => s.enabled).length} online`,
        `Neural link … ${link}`,
        `All systems online.`,
      ]);
    })();
    return () => {
      cancelled = true;
    };
  }, [chip, settings, provider, motion]);

  useEffect(() => {
    if (done || !lines.length) return;
    if (shown < lines.length) {
      const t = setTimeout(() => setShown((n) => n + 1), shown === 0 ? 380 : 210);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => finish(), 650);
    return () => clearTimeout(t);
  });

  const finish = () => {
    try {
      if (chip) sessionStorage.setItem(KEY + chip.id, '1');
    } catch {
      /* storage unavailable */
    }
    setDone(true);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && finish();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (done || !chip) return null;
  const complete = shown >= lines.length && lines.length > 0;
  return (
    <div
      className="overlay fixed inset-0 z-[100] flex cursor-pointer flex-col items-center justify-center bg-bg"
      style={complete ? { animation: 'boot-out 600ms 300ms var(--ease-out) forwards' } : undefined}
      onClick={finish}
      data-testid="boot-sequence"
    >
      <div className="hud-grid absolute inset-0" />
      <Orb state={complete ? 'idle' : 'thinking'} size={150} className="anim-rise" />
      <h1 className="mt-8 text-[2em] font-semibold tracking-[0.5em] text-fg anim-rise" style={{ animationDelay: '120ms' }}>
        {chip.name.toUpperCase()}
      </h1>
      <div className="mt-6 h-40 w-[420px] font-mono text-[0.82em] leading-7 text-muted">
        {lines.slice(0, shown).map((l, i) => (
          <div key={l} className="flex items-center gap-3" style={{ animation: 'type-in 260ms steps(24) both' }}>
            <span className="text-accent">{i === lines.length - 1 ? '◆' : '▸'}</span>
            <span className={i === lines.length - 1 ? 'text-accent' : undefined}>{l}</span>
          </div>
        ))}
      </div>
      <p className="absolute bottom-8 hud-label">Click or press Esc to skip</p>
    </div>
  );
}
