import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronRight, Info, ShieldAlert } from 'lucide-react';
import type { Briefing, BriefingItem, SystemVitals } from '@shared/types';
import { useApp, useOrbState, type Route } from '../../state/store';
import { call } from '../../lib/api';
import { bytes } from '../../lib/format';
import { cx } from '../ui';
import { Orb } from './Orb';
import { Gauge } from './Gauge';

const TONE: Record<BriefingItem['tone'], { icon: typeof Info; cls: string }> = {
  alert: { icon: ShieldAlert, cls: 'text-danger' },
  attention: { icon: AlertTriangle, cls: 'text-warning' },
  info: { icon: Info, cls: 'text-accent' },
  ok: { icon: CheckCircle2, cls: 'text-success' },
};

function uptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return d ? `${d}d ${h}h` : `${h}h ${Math.floor((s % 3600) / 60)}m`;
}

/** Dashboard hero: the assistant's core, a locally computed briefing, and live system vitals. */
export function Hero() {
  const { info, navigate, live, approvals, settings } = useApp();
  const addressAs = settings?.experience.addressAs;
  const orb = useOrbState();
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [vitals, setVitals] = useState<SystemVitals | null>(null);
  const name = (info?.chip.name ?? 'FRIDAY').toUpperCase();

  const loadBriefing = useCallback(() => void call('briefing:get').then(setBriefing).catch(() => undefined), []);
  const liveCount = Object.keys(live).length;
  useEffect(() => {
    loadBriefing();
    const t = setInterval(loadBriefing, 60_000);
    return () => clearInterval(t);
  }, [loadBriefing, liveCount, approvals.length, addressAs]);
  useEffect(() => {
    const tick = () => !document.hidden && void call('system:vitals').then(setVitals).catch(() => undefined);
    tick();
    const t = setInterval(tick, 3000);
    return () => clearInterval(t);
  }, []);

  const open = (item: BriefingItem) => {
    if (!item.link) return;
    const r = item.link.route;
    const route: Route =
      r === 'tasks' ? { name: 'tasks', taskId: item.link.id } : r === 'projects' ? { name: 'projects', projectId: item.link.id } : r === 'settings' ? { name: 'settings', section: 'ai' } : r === 'chat' ? { name: 'chat', conversationId: item.link.id ?? null } : r === 'knowledge' ? { name: 'knowledge', entityId: item.link.id } : { name: r };
    navigate(route);
  };

  const mem = vitals ? (vitals.memory.usedBytes / vitals.memory.totalBytes) * 100 : null;
  const disk = vitals?.disk ? (1 - vitals.disk.freeBytes / vitals.disk.totalBytes) * 100 : null;

  return (
    <section className="glass hud-border anim-rise relative overflow-hidden rounded-2xl border border-line p-6" data-testid="hero">
      <div className="ambient pointer-events-none absolute -right-24 -top-24 size-72 rounded-full" style={{ background: 'radial-gradient(circle, var(--accent-faint), transparent 70%)' }} />
      <div className="relative flex items-start gap-7">
        <Orb state={orb} size={132} label />
        <div className="min-w-0 flex-1">
          <div className="hud-label">{name} · status report</div>
          <h2 className="mt-1.5 text-[1.65em] font-semibold tracking-tight text-fg" data-testid="greeting">
            {briefing?.greeting ?? '…'}
          </h2>
          <p className="mt-0.5 text-muted">{briefing?.summary}</p>
          <ul className="stagger mt-4 grid grid-cols-1 gap-1.5 xl:grid-cols-2">
            {briefing?.items.slice(0, 8).map((i) => {
              const T = TONE[i.tone];
              return (
                <li key={i.id}>
                  <button type="button" onClick={() => open(i)} className="group flex w-full items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-surface-3/60">
                    <T.icon className={cx('mt-0.5 size-4 shrink-0', T.cls)} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[0.9em] text-fg">{i.title}</span>
                      {i.detail && <span className="block truncate text-[0.78em] text-faint">{i.detail}</span>}
                    </span>
                    {i.link && <ChevronRight className="mt-0.5 size-3.5 text-faint opacity-0 transition-opacity group-hover:opacity-100" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="shrink-0">
          <div className="grid grid-cols-2 gap-x-4 gap-y-3">
            <Gauge label="CPU" value={vitals?.cpuPercent ?? null} />
            <Gauge label="Memory" value={mem} detail={vitals ? `${bytes(vitals.memory.usedBytes)}` : undefined} />
            <Gauge label="Disk" value={disk} detail={vitals?.disk ? `${bytes(vitals.disk.freeBytes)} free` : undefined} warnAt={90} />
            {vitals?.battery ? (
              <Gauge label={vitals.battery.charging ? 'Battery ⚡' : 'Battery'} value={vitals.battery.percent} warnAt={101} />
            ) : (
              <Gauge label="Load" value={vitals ? Math.min(100, (vitals.loadAverage / Math.max(1, navigator.hardwareConcurrency || 8)) * 100) : null} />
            )}
          </div>
          {vitals && <p className="mt-2 text-center text-[0.72em] text-faint">{vitals.host} · up {uptime(vitals.uptimeSeconds)}</p>}
        </div>
      </div>
    </section>
  );
}
