export type DiffLine = {
  kind: 'same' | 'removed' | 'added';
  beforeLine: number | null;
  afterLine: number | null;
  text: string;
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

  // Strip common prefix and suffix first to keep LCS small and fast.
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
