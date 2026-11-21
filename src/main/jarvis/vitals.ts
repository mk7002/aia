import { promises as fs } from 'node:fs';
import os from 'node:os';
import type { SystemVitals } from '@shared/types';
import { runProcess } from '../tools/processRunner';

type CpuSample = { idle: number; total: number };

function sampleCpu(): CpuSample {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.irq + t.idle;
  }
  return { idle, total };
}

/** Parse `pmset -g batt` output, e.g. "-InternalBattery-0 (id=…)	87%; charging; 1:02 remaining". */
export function parsePmset(out: string): SystemVitals['battery'] {
  const m = /(\d{1,3})%;\s*([a-zA-Z ]+?);/.exec(out);
  if (!m) return null;
  const state = m[2]!.trim().toLowerCase();
  return { percent: Number(m[1]), charging: state === 'charging' || state === 'charged' || state === 'finishing charge' || /AC Power/.test(out) };
}

/**
 * Activity-Monitor-style "memory used" from `vm_stat`: app (active) + wired + compressed pages.
 * os.freemem() alone makes macOS look almost full because it ignores reclaimable cache.
 */
export function parseVmStat(out: string, totalBytes: number): number | null {
  const page = Number(/page size of (\d+) bytes/.exec(out)?.[1] ?? 0);
  const pages = (label: string) => Number(new RegExp(`${label}:\\s+(\\d+)`).exec(out)?.[1] ?? NaN);
  const used = (pages('Pages active') + pages('Pages wired down') + pages('Pages occupied by compressor')) * page;
  return page && Number.isFinite(used) ? Math.min(used, totalBytes) : null;
}

/** Real, sampled metrics of this Mac. Nothing here is simulated. */
export class VitalsService {
  private lastCpu = sampleCpu();
  private cache: { battery?: { at: number; v: SystemVitals['battery'] }; memory?: { at: number; v: number | null } } = {};

  constructor(private readonly diskPath: () => string) {}

  private async battery(): Promise<SystemVitals['battery']> {
    if (process.platform !== 'darwin') return null;
    if (this.cache.battery && Date.now() - this.cache.battery.at < 60_000) return this.cache.battery.v;
    const r = await runProcess('/usr/bin/pmset', ['-g', 'batt'], { cwd: os.homedir(), timeoutMs: 3000 });
    const v = r.exitCode === 0 ? parsePmset(r.stdout) : null;
    this.cache.battery = { at: Date.now(), v };
    return v;
  }

  private async memoryUsed(total: number): Promise<number> {
    if (process.platform === 'darwin') {
      if (!this.cache.memory || Date.now() - this.cache.memory.at > 4000) {
        const r = await runProcess('/usr/bin/vm_stat', [], { cwd: os.homedir(), timeoutMs: 3000 });
        this.cache.memory = { at: Date.now(), v: r.exitCode === 0 ? parseVmStat(r.stdout, total) : null };
      }
      if (this.cache.memory.v !== null) return this.cache.memory.v;
    }
    return total - os.freemem();
  }

  async sample(): Promise<SystemVitals> {
    const now = sampleCpu();
    const dTotal = now.total - this.lastCpu.total;
    const dIdle = now.idle - this.lastCpu.idle;
    this.lastCpu = now;
    const cpuPercent = dTotal > 0 ? Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 100))) : 0;
    const totalBytes = os.totalmem();
    let disk: SystemVitals['disk'] = null;
    try {
      const st = await fs.statfs(this.diskPath());
      disk = { freeBytes: st.bavail * st.bsize, totalBytes: st.blocks * st.bsize };
    } catch {
      /* unavailable */
    }
    return {
      cpuPercent,
      memory: { usedBytes: await this.memoryUsed(totalBytes), totalBytes },
      disk,
      battery: await this.battery(),
      loadAverage: Math.round((os.loadavg()[0] ?? 0) * 100) / 100,
      uptimeSeconds: Math.round(os.uptime()),
      host: os.hostname().replace(/\.local$/, ''),
      sampledAt: new Date().toISOString(),
    };
  }
}
