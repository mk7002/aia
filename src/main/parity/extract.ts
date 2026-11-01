// Static, regex-based extraction of public API surface from Android (Kotlin/Java)
// and iOS (Swift/Objective-C) sources. Heuristic by design: it produces evidence
// (file:line + signature) for a human or the model to verify, not a compiler-grade AST.
import type { SymbolEvidence } from '@shared/types';

export interface SourceFile {
  relPath: string;
  text: string;
}

const KOTLIN_MODIFIERS = '(?:(?:public|open|abstract|final|override|suspend|inline|operator|infix|tailrec|external|data|sealed|enum|annotation|inner|value|companion|expect|actual|@\\w+(?:\\([^)]*\\))?)\\s+)*';
const SWIFT_MODIFIERS = '(?:(?:public|open|static|class|final|override|mutating|nonmutating|nonisolated|convenience|required|dynamic|@objc(?:\\([^)]*\\))?|@discardableResult|@MainActor|@available\\([^)]*\\)|@inlinable|@\\w+)\\s+)*';

const EVENT_CALL_RE = /\b(?:track|trackEvent|logEvent|log|sendEvent|emit|record|recordEvent|postEvent|fireEvent|dispatchEvent|event)\s*\(\s*(?:name\s*[:=]\s*|event\s*[:=]\s*|_?\s*)?@?"([A-Za-z][\w .:-]{1,80})"/g;

/** Collect text from `startLine` until parentheses balance (max 12 lines). */
function collectParams(lines: string[], start: number, fromCol: number): string {
  let depth = 0;
  let out = '';
  let started = false;
  for (let i = start; i < Math.min(lines.length, start + 12); i++) {
    const line = i === start ? lines[i]!.slice(fromCol) : lines[i]!;
    for (const ch of line) {
      if (ch === '(') {
        depth++;
        if (!started) {
          started = true;
          continue;
        }
      } else if (ch === ')') {
        depth--;
        if (started && depth === 0) return out;
      }
      if (started) out += ch;
    }
    if (started) out += ' ';
  }
  return out;
}

/** Split a parameter list on top-level commas. */
export function splitParams(params: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of params) {
    if ('<([{'.includes(ch)) depth++;
    if ('>)]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function isTestPath(rel: string): boolean {
  return /(^|\/)(test|tests|androidTest|testDebug|UITests|Tests|__tests__)(\/|$)|Tests?\.(kt|java|swift|m)$|Spec\.(kt|swift)$/i.test(rel);
}

function containerTracker() {
  const stack: Array<{ name: string; depth: number }> = [];
  let depth = 0;
  return {
    current: () => stack[stack.length - 1]?.name ?? null,
    push: (name: string) => stack.push({ name, depth: depth + 1 }),
    feed(line: string) {
      for (const ch of line.replace(/"(?:\\.|[^"\\])*"/g, '""')) {
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          while (stack.length && stack[stack.length - 1]!.depth > depth) stack.pop();
        }
      }
    },
  };
}

export function extractKotlin(file: SourceFile): SymbolEvidence[] {
  const out: SymbolEvidence[] = [];
  const lines = file.text.split('\n');
  const tracker = containerTracker();
  const classRe = new RegExp(`^\\s*${KOTLIN_MODIFIERS}(class|interface|object)\\s+(\\w+)`);
  const funRe = new RegExp(`^\\s*${KOTLIN_MODIFIERS}fun\\s+(?:<[^>]+>\\s*)?(?:[\\w.<>?]+\\.)?(\\w+)\\s*\\(`);
  const constRe = /^\s*(?:(?:public|internal|private)\s+)?const\s+val\s+(\w+)\s*(?::\s*\w+)?\s*=\s*"([^"]*)"/;
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    const isPrivate = /^\s*(private|internal|protected)\b/.test(line) || /\b(private|internal)\s+(fun|class|val|var|object|interface)\b/.test(line);
    const c = classRe.exec(line);
    if (c && !isPrivate) {
      out.push({ name: c[2]!, kind: 'class', signature: trimmed.replace(/\{.*$/, '').trim(), params: [], file: file.relPath, line: i + 1, container: tracker.current() });
      if (line.includes('{')) tracker.push(c[2]!);
    }
    const f = funRe.exec(line);
    if (f && !isPrivate) {
      const params = splitParams(collectParams(lines, i, line.indexOf('(', line.indexOf('fun '))));
      out.push({ name: f[1]!, kind: 'function', signature: trimmed.replace(/\{.*$/, '').replace(/=\s*$/, '').trim().slice(0, 300), params, file: file.relPath, line: i + 1, container: tracker.current() });
    }
    const k = constRe.exec(line);
    if (k && !isPrivate) out.push({ name: k[1]!, kind: 'constant', signature: `${k[1]} = "${k[2]}"`, params: [k[2]!], file: file.relPath, line: i + 1, container: tracker.current() });
    tracker.feed(line);
  });
  return out.concat(extractEvents(file));
}

export function extractJava(file: SourceFile): SymbolEvidence[] {
  const out: SymbolEvidence[] = [];
  const lines = file.text.split('\n');
  const tracker = containerTracker();
  const classRe = /^\s*public\s+(?:(?:static|final|abstract|sealed)\s+)*(class|interface|enum|@interface)\s+(\w+)/;
  const methodRe = /^\s*public\s+(?:(?:static|final|synchronized|abstract|default|native)\s+)*(?:<[^>]+>\s+)?([\w.<>[\],?\s]+?)\s+(\w+)\s*\(/;
  const ctorRe = /^\s*public\s+(\w+)\s*\(/;
  const constRe = /^\s*public\s+static\s+final\s+String\s+(\w+)\s*=\s*"([^"]*)"/;
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    const c = classRe.exec(line);
    if (c) {
      out.push({ name: c[2]!, kind: 'class', signature: trimmed.replace(/\{.*$/, '').trim(), params: [], file: file.relPath, line: i + 1, container: tracker.current() });
      if (line.includes('{')) tracker.push(c[2]!);
    }
    const k = constRe.exec(line);
    if (k) out.push({ name: k[1]!, kind: 'constant', signature: `${k[1]} = "${k[2]}"`, params: [k[2]!], file: file.relPath, line: i + 1, container: tracker.current() });
    else {
      const m = methodRe.exec(line);
      const ctor = !m ? ctorRe.exec(line) : null;
      const name = m?.[2] ?? (ctor && ctor[1] === tracker.current() ? 'init' : null);
      if (name && !/^(if|for|while|switch|return|new)$/.test(name)) {
        const params = splitParams(collectParams(lines, i, line.indexOf('(')));
        out.push({ name, kind: 'function', signature: trimmed.replace(/\{.*$/, '').trim().slice(0, 300), params, file: file.relPath, line: i + 1, container: tracker.current() });
      }
    }
    tracker.feed(line);
  });
  return out.concat(extractEvents(file));
}

export function extractSwift(file: SourceFile): SymbolEvidence[] {
  const out: SymbolEvidence[] = [];
  const lines = file.text.split('\n');
  const tracker = containerTracker();
  const typeRe = new RegExp(`^\\s*${SWIFT_MODIFIERS}(class|struct|protocol|enum|actor|extension)\\s+(\\w+)`);
  const funcRe = new RegExp(`^\\s*${SWIFT_MODIFIERS}func\\s+(\\w+)\\s*(?:<[^>]+>)?\\s*\\(`);
  const initRe = new RegExp(`^\\s*${SWIFT_MODIFIERS}init[?!]?\\s*\\(`);
  const constRe = /^\s*(?:(?:public|open|static|internal)\s+)*(?:static\s+)?let\s+(\w+)\s*(?::\s*String)?\s*=\s*"([^"]*)"/;
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    const isPrivate = /^\s*(?:@\w+\s+)*(private|fileprivate)\b/.test(line);
    const t = typeRe.exec(line);
    if (t) {
      if (!isPrivate && t[1] !== 'extension') out.push({ name: t[2]!, kind: 'class', signature: trimmed.replace(/\{.*$/, '').trim(), params: [], file: file.relPath, line: i + 1, container: tracker.current() });
      if (line.includes('{')) tracker.push(t[2]!);
    }
    const f = funcRe.exec(line);
    if (f && !isPrivate) {
      const params = splitParams(collectParams(lines, i, line.indexOf('(', line.indexOf('func '))));
      out.push({ name: f[1]!, kind: 'function', signature: trimmed.replace(/\{.*$/, '').trim().slice(0, 300), params, file: file.relPath, line: i + 1, container: tracker.current() });
    } else if (initRe.test(line) && !isPrivate) {
      const params = splitParams(collectParams(lines, i, line.indexOf('(')));
      out.push({ name: 'init', kind: 'function', signature: trimmed.replace(/\{.*$/, '').trim().slice(0, 300), params, file: file.relPath, line: i + 1, container: tracker.current() });
    }
    const k = constRe.exec(line);
    if (k && !isPrivate) out.push({ name: k[1]!, kind: 'constant', signature: `${k[1]} = "${k[2]}"`, params: [k[2]!], file: file.relPath, line: i + 1, container: tracker.current() });
    tracker.feed(line);
  });
  return out.concat(extractEvents(file));
}

export function extractObjC(file: SourceFile): SymbolEvidence[] {
  const out: SymbolEvidence[] = [];
  const lines = file.text.split('\n');
  let container: string | null = null;
  const isHeader = file.relPath.endsWith('.h');
  lines.forEach((line, i) => {
    const iface = /^\s*@(interface|protocol)\s+(\w+)/.exec(line);
    if (iface) {
      container = iface[2]!;
      if (isHeader) out.push({ name: iface[2]!, kind: 'class', signature: line.trim(), params: [], file: file.relPath, line: i + 1, container: null });
    }
    if (/^\s*@end\b/.test(line)) container = null;
    const m = isHeader ? /^\s*([-+])\s*\(([^)]*)\)\s*([^;{]+)/.exec(line) : null;
    if (m) {
      const selector = m[3]!.trim();
      const parts = selector.split(/\s+(?=\w+:)/);
      const first = parts[0]!.split(':')[0]!.trim();
      const params = parts.filter((p) => p.includes(':')).map((p) => p.replace(/\s+/g, ' ').trim());
      out.push({ name: first, kind: 'function', signature: line.trim().replace(/;$/, ''), params, file: file.relPath, line: i + 1, container });
    }
    const k = /(?:NSString\s*\*\s*const|FOUNDATION_EXPORT\s+NSString\s*\*\s*const|static\s+NSString\s*\*\s*const)\s+(\w+)\s*=\s*@"([^"]*)"/.exec(line);
    if (k) out.push({ name: k[1]!, kind: 'constant', signature: `${k[1]} = @"${k[2]}"`, params: [k[2]!], file: file.relPath, line: i + 1, container });
  });
  return out.concat(extractEvents(file));
}

function extractEvents(file: SourceFile): SymbolEvidence[] {
  const out: SymbolEvidence[] = [];
  const lines = file.text.split('\n');
  lines.forEach((line, i) => {
    EVENT_CALL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = EVENT_CALL_RE.exec(line))) {
      out.push({ name: m[1]!, kind: 'event', signature: line.trim().slice(0, 200), params: [], file: file.relPath, line: i + 1, container: null });
    }
  });
  return out;
}

export function extractFor(file: SourceFile): SymbolEvidence[] {
  if (isTestPath(file.relPath)) return [];
  if (file.relPath.endsWith('.kt') || file.relPath.endsWith('.kts')) return extractKotlin(file);
  if (file.relPath.endsWith('.java')) return extractJava(file);
  if (file.relPath.endsWith('.swift')) return extractSwift(file);
  if (file.relPath.endsWith('.h') || file.relPath.endsWith('.m') || file.relPath.endsWith('.mm')) return extractObjC(file);
  return [];
}

// ---------------------------------------------------------------- normalisation

const SUFFIXES = ['withcompletionhandler', 'withcompletion', 'completion', 'async', 'callback', 'listener', 'delegate', 'handler', 'impl'];

/** Normalise a symbol name for cross-platform matching. */
export function normalizeName(name: string, kind: SymbolEvidence['kind']): string {
  if (kind === 'event' || kind === 'constant') return name.toLowerCase().replace(/[^a-z0-9]/g, '');
  let n = name;
  // Drop 2–3 letter ObjC-style class prefixes (e.g. "FSAnalytics" → "Analytics").
  if (kind === 'class') n = n.replace(/^[A-Z]{2,3}(?=[A-Z][a-z])/, '');
  n = n.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const s of SUFFIXES) if (n.length > s.length + 3 && n.endsWith(s)) n = n.slice(0, -s.length);
  // ObjC/Swift "initWithConfig" / "trackEvent" style first parts.
  n = n.replace(/^initwith.+$/, 'init');
  return n;
}

export interface ParamInfo {
  label: string;
  type: string;
  hasDefault: boolean;
  defaultValue: string | null;
}

export function parseParam(p: string): ParamInfo {
  const def = /=\s*(.+)$/.exec(p);
  const noDefault = p.replace(/=\s*.+$/, '').trim();
  // Kotlin "name: Type", Swift "label name: Type" / "_ name: Type", Java "Type name", ObjC "name:(Type)arg".
  const objc = /^(\w+):\s*\(([^)]*)\)\s*\w*/.exec(noDefault);
  if (objc) return { label: objc[1]!.toLowerCase(), type: normalizeType(objc[2]!), hasDefault: false, defaultValue: null };
  const colon = noDefault.indexOf(':');
  if (colon > 0) {
    const names = noDefault.slice(0, colon).trim().split(/\s+/);
    const label = names[names.length - 1]!.replace(/^(vararg|val|var|inout|@\w+)\s*/, '');
    return { label: label.toLowerCase(), type: normalizeType(noDefault.slice(colon + 1)), hasDefault: !!def, defaultValue: def ? def[1]!.trim() : null };
  }
  const parts = noDefault.replace(/@\w+\s+/g, '').replace(/\bfinal\s+/, '').trim().split(/\s+/);
  return { label: (parts[parts.length - 1] ?? '').toLowerCase(), type: normalizeType(parts.slice(0, -1).join(' ')), hasDefault: false, defaultValue: null };
}

/** Map platform types onto a shared vocabulary so String/NSString/String? compare sensibly. */
export function normalizeType(t: string): string {
  const s = t.replace(/\s+/g, '').replace(/^(inout|@escaping|@Sendable)/, '');
  const optional = /[?!]$|^Optional<|nullable|@Nullable|\*_Nullable/.test(s);
  const base = s.replace(/[?!]$/, '').replace(/^(nullable|_Nullable|_Nonnull)/, '').replace(/\*/g, '');
  const map: Array<[RegExp, string]> = [
    [/^(String|NSString|CharSequence)$/i, 'string'],
    [/^(Int|Integer|Long|NSInteger|Int32|Int64|UInt|NSUInteger|int|long|short)$/, 'int'],
    [/^(Double|Float|CGFloat|double|float|NSNumber|Number|TimeInterval)$/, 'number'],
    [/^(Boolean|Bool|BOOL|boolean)$/, 'bool'],
    [/^(Map<.*>|HashMap<.*>|\[.+:.+\]|NSDictionary.*|Dictionary<.*>|JSONObject)$/, 'map'],
    [/^(List<.*>|ArrayList<.*>|Array<.*>|\[[^:]+\]|NSArray.*|Set<.*>|NSSet.*)$/, 'list'],
    [/^(\(.*\)->.*|.*Callback|.*Listener|.*Handler|.*Block|\(\(.*\)->.*\)|.*Completion)$/, 'callback'],
    [/^(Date|NSDate|java\.util\.Date|Instant)$/, 'date'],
    [/^(URL|NSURL|Uri|java\.net\.URL)$/, 'url'],
    [/^(Context|UIApplication|Application|UIViewController|Activity)$/, 'platform-context'],
  ];
  const hit = map.find(([re]) => re.test(base));
  return `${hit ? hit[1] : base.toLowerCase()}${optional ? '?' : ''}`;
}

/** Defaults that mean "no value" on both platforms. */
export function sameDefault(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  const norm = (v: string | null) => (v == null ? null : v.replace(/\s+/g, '').replace(/^(nil|null|NULL|Nil)$/, 'null').replace(/^(\d+)(L|f|F|\.0)?$/, '$1').replace(/^(emptyMap\(\)|\[:\]|mapOf\(\))$/, '{}').replace(/^(emptyList\(\)|\[\]|listOf\(\))$/, '[]'));
  return norm(a) === norm(b);
}
