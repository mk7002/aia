import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ParityReport, ParityRow, ParityStatus, SymbolEvidence } from '@shared/types';
import type { Db } from '../db/database';
import { FridayError, throwIfAborted } from '../core/errors';
import type { Logger } from '../core/logger';
import { atomicWrite, newId, nowIso } from '../core/util';
import { similarity } from '../brain/memoryFile';
import { walkFiles } from '../projects/fileWalker';
import { extractFor, normalizeName, parseParam, sameDefault, type SourceFile } from './extract';

const ANDROID_EXT = new Set(['.kt', '.java']);
const IOS_EXT = new Set(['.swift', '.h', '.m', '.mm']);
const MAX_FILES = 8000;
const STATUSES: ParityStatus[] = ['equivalent', 'partially_equivalent', 'missing_android', 'missing_ios', 'behavior_differs', 'manual_verification'];

const ref = (s: SymbolEvidence) => `${s.file}:${s.line}`;

async function loadSources(root: string, exts: Set<string>, excluded: string[], signal?: AbortSignal): Promise<SourceFile[]> {
  const { entries } = await walkFiles(root, { excludedNames: [...excluded, 'build', 'Pods', 'Carthage', 'DerivedData', 'generated'], maxFiles: MAX_FILES * 3, signal });
  const files: SourceFile[] = [];
  for (const e of entries) {
    if (e.isDirectory || !exts.has(path.extname(e.relPath)) || e.size > 800_000) continue;
    try {
      files.push({ relPath: e.relPath, text: await fs.readFile(e.absPath, 'utf8') });
    } catch {
      /* unreadable */
    }
    if (files.length >= MAX_FILES) break;
  }
  return files;
}

interface Group {
  key: string;
  kind: SymbolEvidence['kind'];
  symbols: SymbolEvidence[];
}

function group(symbols: SymbolEvidence[]): Map<string, Group> {
  const m = new Map<string, Group>();
  for (const s of symbols) {
    const key = `${s.kind}:${normalizeName(s.name, s.kind)}`;
    if (!key.endsWith(':')) {
      const g = m.get(key) ?? { key, kind: s.kind, symbols: [] };
      g.symbols.push(s);
      m.set(key, g);
    }
  }
  return m;
}

/** Choose the representative overload: the one with most parameters (usually the full API). */
const pick = (g: Group): SymbolEvidence => [...g.symbols].sort((a, b) => b.params.length - a.params.length)[0]!;

function compareFunctions(a: SymbolEvidence, i: SymbolEvidence): { status: ParityStatus; evidence: string; severity: ParityRow['severity']; recommendation: string; confidence: ParityRow['confidence'] } {
  const ap = a.params.map(parseParam);
  const ip = i.params.map(parseParam).filter((p) => p.type !== 'platform-context');
  const apNoCtx = ap.filter((p) => p.type !== 'platform-context');
  const aRequired = apNoCtx.filter((p) => !p.hasDefault).length;
  const iRequired = ip.filter((p) => !p.hasDefault).length;
  const notes: string[] = [];
  if (apNoCtx.length !== ip.length) notes.push(`parameter count differs (Android ${apNoCtx.length}, iOS ${ip.length})`);
  else if (aRequired !== iRequired) notes.push(`required parameters differ (Android ${aRequired}, iOS ${iRequired})`);
  const typeDiffs: string[] = [];
  const defaultDiffs: string[] = [];
  apNoCtx.forEach((p, idx) => {
    const q = ip[idx];
    if (!q) return;
    if (p.type.replace(/\?$/, '') !== q.type.replace(/\?$/, '')) typeDiffs.push(`#${idx + 1} ${p.type} vs ${q.type}`);
    else if (p.type.endsWith('?') !== q.type.endsWith('?')) typeDiffs.push(`#${idx + 1} nullability ${p.type} vs ${q.type}`);
    if (p.hasDefault && q.hasDefault && !sameDefault(p.defaultValue, q.defaultValue)) defaultDiffs.push(`${p.label}: ${p.defaultValue} vs ${q.defaultValue}`);
    else if (p.hasDefault !== q.hasDefault) defaultDiffs.push(`${p.label}: default only on ${p.hasDefault ? 'Android' : 'iOS'}`);
  });
  if (typeDiffs.length) notes.push(`parameter types differ (${typeDiffs.slice(0, 3).join('; ')})`);
  if (defaultDiffs.length) notes.push(`default values differ (${defaultDiffs.slice(0, 3).join('; ')})`);

  if (!notes.length) {
    return { status: 'equivalent', evidence: 'Signatures match (names, parameter count, normalised types). Runtime behaviour not verified.', severity: 'info', recommendation: 'No action, unless behaviour differences are reported.', confidence: 'medium' };
  }
  if (defaultDiffs.length && !typeDiffs.length && apNoCtx.length === ip.length) {
    return { status: 'behavior_differs', evidence: notes.join('; '), severity: 'medium', recommendation: 'Align default values or document the platform difference.', confidence: 'medium' };
  }
  return { status: 'partially_equivalent', evidence: notes.join('; '), severity: apNoCtx.length !== ip.length ? 'medium' : 'low', recommendation: 'Compare both implementations and align the public signature.', confidence: 'medium' };
}

/** Before declaring something missing, search the other repo's raw text for the name or close aliases. */
function aliasSearch(name: string, files: SourceFile[]): string | null {
  const variants = new Set([name, name.charAt(0).toLowerCase() + name.slice(1), name.replace(/^[A-Z]{2,3}(?=[A-Z][a-z])/, ''), name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())]);
  const res = [...variants].filter((v) => v.length >= 4).map((v) => new RegExp(`\\b${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'));
  for (const f of files) {
    const lines = f.text.split('\n');
    for (let n = 0; n < lines.length; n++) {
      if (res.some((r) => r.test(lines[n]!))) return `${f.relPath}:${n + 1}`;
    }
  }
  return null;
}

export class ParityService {
  constructor(
    private readonly db: Db,
    private readonly exportsDir: string,
    private readonly logger: Logger,
    private readonly excluded: () => string[],
  ) {}

  async analyze(androidPath: string, iosPath: string, signal?: AbortSignal): Promise<ParityReport> {
    const [androidFiles, iosFiles] = await Promise.all([loadSources(androidPath, ANDROID_EXT, this.excluded(), signal), loadSources(iosPath, IOS_EXT, this.excluded(), signal)]);
    if (!androidFiles.length) throw new FridayError('validation', `No Kotlin/Java sources found under ${androidPath}`);
    if (!iosFiles.length) throw new FridayError('validation', `No Swift/Objective-C sources found under ${iosPath}`);
    throwIfAborted(signal);
    const aSyms = androidFiles.flatMap(extractFor);
    const iSyms = iosFiles.flatMap(extractFor);
    const aG = group(aSyms);
    const iG = group(iSyms);
    const rows: ParityRow[] = [];
    const matchedIos = new Set<string>();

    for (const [key, g] of aG) {
      throwIfAborted(signal);
      const a = pick(g);
      const exact = iG.get(key);
      if (exact) {
        matchedIos.add(key);
        const i = pick(exact);
        if (g.kind === 'function') rows.push({ feature: a.name, kind: g.kind, android: a, ios: i, ...compareFunctions(a, i) });
        else if (g.kind === 'constant' && a.params[0] !== i.params[0]) rows.push({ feature: a.name, kind: g.kind, android: a, ios: i, status: 'behavior_differs', evidence: `values differ: "${a.params[0]}" vs "${i.params[0]}"`, severity: 'medium', recommendation: 'Align constant values (they may be sent to a backend).', confidence: 'high' });
        else rows.push({ feature: a.name, kind: g.kind, android: a, ios: i, status: 'equivalent', evidence: g.kind === 'event' ? 'Same event name emitted on both platforms (payloads not compared).' : 'Present on both platforms.', severity: 'info', recommendation: 'No action.', confidence: g.kind === 'event' ? 'medium' : 'high' });
        continue;
      }
      // Fuzzy alias match within the same kind.
      const norm = key.slice(key.indexOf(':') + 1);
      let best: { key: string; score: number } | null = null;
      for (const [ik, ig] of iG) {
        if (ig.kind !== g.kind || matchedIos.has(ik)) continue;
        const inorm = ik.slice(ik.indexOf(':') + 1);
        const prefix = norm.length >= 4 && inorm.length >= 4 && (inorm.startsWith(norm) || norm.startsWith(inorm));
        const score = prefix ? 0.8 : similarity(a.name.replace(/([a-z])([A-Z])/g, '$1 $2'), pick(ig).name.replace(/([a-z])([A-Z])/g, '$1 $2'));
        if (score >= 0.6 && (!best || score > best.score)) best = { key: ik, score };
      }
      if (best) {
        matchedIos.add(best.key);
        const i = pick(iG.get(best.key)!);
        rows.push({ feature: a.name, kind: g.kind, android: a, ios: i, status: 'manual_verification', evidence: `Probable alias: Android "${a.name}" ↔ iOS "${i.name}" (name similarity ${Math.round(best.score * 100)}%).`, severity: 'low', recommendation: 'Confirm these implement the same feature, then compare behaviour.', confidence: 'low' });
        continue;
      }
      const hint = aliasSearch(a.name, iosFiles);
      if (hint) rows.push({ feature: a.name, kind: g.kind, android: a, ios: null, status: 'manual_verification', evidence: `Not found as public iOS API, but the name appears at ${hint} (may be internal, private, or differently exposed).`, severity: 'low', recommendation: 'Inspect the iOS reference to decide whether it is exposed differently.', confidence: 'low' });
      else rows.push({ feature: a.name, kind: g.kind, android: a, ios: null, status: 'missing_ios', evidence: `No public iOS symbol or textual alias found (searched ${iosFiles.length} files).`, severity: g.kind === 'function' || g.kind === 'event' || g.kind === 'class' ? 'high' : 'medium', recommendation: `Implement ${a.name} on iOS or document why it is Android-only.`, confidence: 'medium' });
    }

    for (const [key, g] of iG) {
      if (matchedIos.has(key)) continue;
      const i = pick(g);
      const hint = aliasSearch(i.name, androidFiles);
      if (hint) rows.push({ feature: i.name, kind: g.kind, android: null, ios: i, status: 'manual_verification', evidence: `Not found as public Android API, but the name appears at ${hint}.`, severity: 'low', recommendation: 'Inspect the Android reference to decide whether it is exposed differently.', confidence: 'low' });
      else rows.push({ feature: i.name, kind: g.kind, android: null, ios: i, status: 'missing_android', evidence: `No public Android symbol or textual alias found (searched ${androidFiles.length} files).`, severity: g.kind === 'function' || g.kind === 'event' || g.kind === 'class' ? 'high' : 'medium', recommendation: `Implement ${i.name} on Android or document why it is iOS-only.`, confidence: 'medium' });
    }

    const sevOrder = { high: 0, medium: 1, low: 2, info: 3 } as const;
    const statusOrder: Record<ParityStatus, number> = { missing_android: 0, missing_ios: 0, behavior_differs: 1, partially_equivalent: 2, manual_verification: 3, equivalent: 4 };
    rows.sort((x, y) => statusOrder[x.status] - statusOrder[y.status] || sevOrder[x.severity] - sevOrder[y.severity] || x.feature.localeCompare(y.feature));

    const byStatus = Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length])) as Record<ParityStatus, number>;
    const report: ParityReport = {
      id: newId(),
      androidPath,
      iosPath,
      createdAt: nowIso(),
      stats: { androidFiles: androidFiles.length, iosFiles: iosFiles.length, androidSymbols: aSyms.length, iosSymbols: iSyms.length, byStatus },
      rows,
      notes: [
        'Static, heuristic analysis of public declarations (private/internal/fileprivate and test sources excluded).',
        '"Equivalent" means matching signatures only; runtime behaviour, threading and networking were not executed or verified.',
        'Items are marked missing only after an exact match, a fuzzy alias match and a raw-text search of the other repository all failed.',
        androidFiles.length >= MAX_FILES || iosFiles.length >= MAX_FILES ? `File limit (${MAX_FILES}) reached; results may be incomplete.` : '',
      ].filter(Boolean),
    };
    this.db.prepare('INSERT INTO parity_reports (id, android_path, ios_path, report, created_at) VALUES (?, ?, ?, ?, ?)').run(report.id, androidPath, iosPath, JSON.stringify(report), report.createdAt);
    this.logger.info('project', 'parity.analyzed', `SDK parity: ${rows.length} features compared`, { androidPath, iosPath, byStatus });
    return report;
  }

  list(): Array<Pick<ParityReport, 'id' | 'androidPath' | 'iosPath' | 'createdAt'>> {
    return (this.db.prepare('SELECT id, android_path, ios_path, created_at FROM parity_reports ORDER BY created_at DESC LIMIT 50').all() as Array<Record<string, string>>).map((r) => ({
      id: r.id!,
      androidPath: r.android_path!,
      iosPath: r.ios_path!,
      createdAt: r.created_at!,
    }));
  }

  get(id: string): ParityReport {
    const row = this.db.prepare('SELECT report FROM parity_reports WHERE id = ?').get(id) as { report: string } | undefined;
    if (!row) throw new FridayError('not_found', 'Parity report not found');
    return JSON.parse(row.report) as ParityReport;
  }

  toMarkdown(r: ParityReport, maxRows = Infinity): string {
    const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const side = (s: SymbolEvidence | null) => (s ? `\`${esc(s.signature.slice(0, 120))}\` (${ref(s)})` : '—');
    const lines = [
      `# SDK Parity Report`,
      '',
      `- Android: \`${r.androidPath}\` (${r.stats.androidFiles} files, ${r.stats.androidSymbols} symbols)`,
      `- iOS: \`${r.iosPath}\` (${r.stats.iosFiles} files, ${r.stats.iosSymbols} symbols)`,
      `- Generated: ${r.createdAt}`,
      `- Summary: ${Object.entries(r.stats.byStatus).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(' · ')}`,
      '',
      ...r.notes.map((n) => `> ${n}`),
      '',
      '| Feature | Kind | Android implementation | iOS implementation | Parity status | Evidence | Severity | Recommendation |',
      '|---|---|---|---|---|---|---|---|',
      ...r.rows.slice(0, maxRows).map((row) => `| ${esc(row.feature)} | ${row.kind} | ${side(row.android)} | ${side(row.ios)} | ${row.status.replace(/_/g, ' ')} | ${esc(row.evidence)} | ${row.severity} | ${esc(row.recommendation)} |`),
    ];
    if (r.rows.length > maxRows) lines.push('', `… ${r.rows.length - maxRows} more rows (see full export).`);
    return lines.join('\n');
  }

  toCsv(r: ParityReport): string {
    const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const head = ['feature', 'kind', 'android_signature', 'android_location', 'ios_signature', 'ios_location', 'status', 'evidence', 'severity', 'recommendation', 'confidence'];
    const body = r.rows.map((row) =>
      [row.feature, row.kind, row.android?.signature ?? '', row.android ? ref(row.android) : '', row.ios?.signature ?? '', row.ios ? ref(row.ios) : '', row.status, row.evidence, row.severity, row.recommendation, row.confidence].map(q).join(','),
    );
    return [head.join(','), ...body].join('\n') + '\n';
  }

  async export(id: string, format: 'markdown' | 'json' | 'csv'): Promise<string> {
    const r = this.get(id);
    const ext = format === 'markdown' ? 'md' : format;
    const file = path.join(this.exportsDir, 'parity', `parity-${r.createdAt.replace(/[:.]/g, '-')}.${ext}`);
    const content = format === 'markdown' ? this.toMarkdown(r) : format === 'json' ? JSON.stringify(r, null, 2) : this.toCsv(r);
    await atomicWrite(file, content);
    return file;
  }
}
