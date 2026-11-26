export type DiffLine = {
  kind: 'same' | 'removed' | 'added';
  beforeLine: number | null;
  afterLine: number | null;
  text: string;
};

export type InlineSegment = {
  kind: 'same' | 'removed' | 'added';
  text: string;
};

export type InlineDiffRow = DiffLine & {
  segments?: readonly InlineSegment[];
};

export type LineDiffSummary = {
  added: number;
  removed: number;
  unchanged: number;
};

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, '\n').split('\n');
}

export function diffLines(beforeText: string, afterText: string): DiffLine[] {
  const before = splitLines(beforeText);
  const after = splitLines(afterText);

  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) {
    head++;
  }
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail++;
  }

  const result: DiffLine[] = [];
  for (let i = 0; i < head; i++) {
    result.push({ kind: 'same', beforeLine: i + 1, afterLine: i + 1, text: before[i] });
  }

  const midBefore = before.slice(head, before.length - tail);
  const midAfter = after.slice(head, after.length - tail);

  if (midBefore.length * midAfter.length <= 200_000) {
    const m = midBefore.length;
    const n = midAfter.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] =
          midBefore[i] === midAfter[j]
            ? dp[i + 1][j + 1] + 1
            : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midBefore[i] === midAfter[j]) {
        result.push({
          kind: 'same',
          beforeLine: head + i + 1,
          afterLine: head + j + 1,
          text: midBefore[i],
        });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        result.push({
          kind: 'removed',
          beforeLine: head + i + 1,
          afterLine: null,
          text: midBefore[i],
        });
        i++;
      } else {
        result.push({
          kind: 'added',
          beforeLine: null,
          afterLine: head + j + 1,
          text: midAfter[j],
        });
        j++;
      }
    }
    while (i < m) {
      result.push({
        kind: 'removed',
        beforeLine: head + i + 1,
        afterLine: null,
        text: midBefore[i],
      });
      i++;
    }
    while (j < n) {
      result.push({ kind: 'added', beforeLine: null, afterLine: head + j + 1, text: midAfter[j] });
      j++;
    }
  } else {
    for (let i = 0; i < midBefore.length; i++) {
      result.push({
        kind: 'removed',
        beforeLine: head + i + 1,
        afterLine: null,
        text: midBefore[i],
      });
    }
    for (let j = 0; j < midAfter.length; j++) {
      result.push({ kind: 'added', beforeLine: null, afterLine: head + j + 1, text: midAfter[j] });
    }
  }

  for (let k = 0; k < tail; k++) {
    const bIdx = before.length - tail + k;
    const aIdx = after.length - tail + k;
    result.push({ kind: 'same', beforeLine: bIdx + 1, afterLine: aIdx + 1, text: before[bIdx] });
  }
  return result;
}

/**
 * Tokenizes a line into CJK characters, Latin/numeric words, whitespace, or punctuation
 * for crisp paragraph-internal word/character-level diffing.
 */
function tokenizeInline(line: string): string[] {
  return line.match(/[A-Za-z0-9_]+|\s+|[\u4e00-\u9fff]|./gu) ?? [];
}

function mergeSegments(items: InlineSegment[]): InlineSegment[] {
  const merged: InlineSegment[] = [];
  for (const seg of items) {
    if (!seg.text) continue;
    const prev = merged.at(-1);
    if (prev && prev.kind === seg.kind) {
      prev.text += seg.text;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

export function diffInlineSegments(
  beforeLine: string,
  afterLine: string,
): { before: InlineSegment[]; after: InlineSegment[] } {
  const a = tokenizeInline(beforeLine);
  const b = tokenizeInline(afterLine);

  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }

  const beforeSegs: InlineSegment[] = [];
  const afterSegs: InlineSegment[] = [];

  if (head > 0) {
    const prefix = a.slice(0, head).join('');
    beforeSegs.push({ kind: 'same', text: prefix });
    afterSegs.push({ kind: 'same', text: prefix });
  }

  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);

  if (midA.length * midB.length <= 40_000) {
    const m = midA.length;
    const n = midB.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] =
          midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        beforeSegs.push({ kind: 'same', text: midA[i] });
        afterSegs.push({ kind: 'same', text: midB[j] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        beforeSegs.push({ kind: 'removed', text: midA[i] });
        i++;
      } else {
        afterSegs.push({ kind: 'added', text: midB[j] });
        j++;
      }
    }
    while (i < m) {
      beforeSegs.push({ kind: 'removed', text: midA[i++] });
    }
    while (j < n) {
      afterSegs.push({ kind: 'added', text: midB[j++] });
    }
  } else {
    if (midA.length) beforeSegs.push({ kind: 'removed', text: midA.join('') });
    if (midB.length) afterSegs.push({ kind: 'added', text: midB.join('') });
  }

  if (tail > 0) {
    const suffix = a.slice(a.length - tail).join('');
    beforeSegs.push({ kind: 'same', text: suffix });
    afterSegs.push({ kind: 'same', text: suffix });
  }

  return {
    before: mergeSegments(beforeSegs),
    after: mergeSegments(afterSegs),
  };
}

/**
 * Enhances line-level diffs by pairing adjacent removed/added blocks
 * with paragraph-internal character/word highlights.
 */
export function buildInlineDiffRows(beforeText: string, afterText: string): InlineDiffRow[] {
  const rows: InlineDiffRow[] = diffLines(beforeText, afterText).map((row) => ({ ...row }));
  let idx = 0;
  while (idx < rows.length) {
    if (rows[idx]!.kind !== 'removed') {
      idx++;
      continue;
    }
    const removedStart = idx;
    while (idx < rows.length && rows[idx]!.kind === 'removed') idx++;
    const addedStart = idx;
    while (idx < rows.length && rows[idx]!.kind === 'added') idx++;

    const pairCount = Math.min(addedStart - removedStart, idx - addedStart);
    for (let k = 0; k < pairCount; k++) {
      const remRow = rows[removedStart + k]!;
      const addRow = rows[addedStart + k]!;
      const paired = diffInlineSegments(remRow.text, addRow.text);
      remRow.segments = paired.before;
      addRow.segments = paired.after;
    }
  }
  return rows;
}

export function summarizeLineDiff(rows: readonly DiffLine[]): LineDiffSummary {
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const row of rows) {
    if (row.kind === 'added') added++;
    else if (row.kind === 'removed') removed++;
    else unchanged++;
  }
  return { added, removed, unchanged };
}
