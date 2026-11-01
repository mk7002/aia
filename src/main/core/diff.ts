// Minimal Myers diff producing unified-diff output. Used for change previews,
// approval summaries and the compare_files tool.

type Op = { kind: ' ' | '-' | '+'; line: string };

function myers(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const v = new Map<number, number>([[1, 0]]);
  const trace: Array<Map<number, number>> = [];
  outer: for (let d = 0; d <= max; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1)) ? (v.get(k + 1) ?? 0) : (v.get(k - 1) ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v.set(k, x);
      if (x >= n && y >= m) break outer;
    }
  }
  // Backtrack
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
    const vd = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && (vd.get(k - 1) ?? -1) < (vd.get(k + 1) ?? -1)) ? k + 1 : k - 1;
    const prevX = vd.get(prevK) ?? 0;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ kind: ' ', line: a[x - 1]! });
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) ops.push({ kind: '+', line: b[y - 1]! });
      else ops.push({ kind: '-', line: a[x - 1]! });
    }
    x = prevX;
    y = prevY;
  }
  return ops.reverse();
}

export interface DiffStats {
  added: number;
  removed: number;
}

export function unifiedDiff(oldText: string, newText: string, oldName = 'a', newName = 'b', context = 3, maxLines = 4000): { diff: string; stats: DiffStats } {
  const a = oldText === '' ? [] : oldText.split('\n');
  const b = newText === '' ? [] : newText.split('\n');
  if (a.length > maxLines || b.length > maxLines) {
    return { diff: `--- ${oldName}\n+++ ${newName}\n(file too large for an inline diff: ${a.length} → ${b.length} lines)`, stats: { added: b.length, removed: a.length } };
  }
  const ops = myers(a, b);
  const stats = { added: ops.filter((o) => o.kind === '+').length, removed: ops.filter((o) => o.kind === '-').length };
  if (!stats.added && !stats.removed) return { diff: '', stats };

  const out: string[] = [`--- ${oldName}`, `+++ ${newName}`];
  let i = 0;
  let aLine = 1;
  let bLine = 1;
  while (i < ops.length) {
    // Skip to the next change.
    let j = i;
    while (j < ops.length && ops[j]!.kind === ' ') j++;
    if (j >= ops.length) break;
    const start = Math.max(i, j - context);
    for (let s = i; s < start; s++) {
      aLine++;
      bLine++;
    }
    // Extend the hunk while changes are within 2*context of each other.
    let end = j;
    let lastChange = j;
    while (end < ops.length) {
      if (ops[end]!.kind !== ' ') lastChange = end;
      else if (end - lastChange > context * 2) break;
      end++;
    }
    const hunkEnd = Math.min(ops.length, lastChange + context + 1);
    const hunk = ops.slice(start, hunkEnd);
    const aCount = hunk.filter((o) => o.kind !== '+').length;
    const bCount = hunk.filter((o) => o.kind !== '-').length;
    out.push(`@@ -${aCount ? aLine : aLine - 1},${aCount} +${bCount ? bLine : bLine - 1},${bCount} @@`);
    for (const o of hunk) {
      out.push(`${o.kind}${o.line}`);
      if (o.kind !== '+') aLine++;
      if (o.kind !== '-') bLine++;
    }
    i = hunkEnd;
  }
  return { diff: out.join('\n'), stats };
}
