import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffLines, summarizeLineDiff } from '../src/approval-diff.ts';

test('diffLines produces line-level same, removed, and added entries with line numbers', () => {
  const before = '第一行：时锁城\n第二行：旧规则\n第三行：钟塔';
  const after = '第一行：时锁城\n第二行：新规则\n第二行补充：禁止夜间登塔\n第三行：钟塔';
  const rows = diffLines(before, after);
  assert.deepEqual(rows, [
    { kind: 'same', beforeLine: 1, afterLine: 1, text: '第一行：时锁城' },
    { kind: 'removed', beforeLine: 2, afterLine: null, text: '第二行：旧规则' },
    { kind: 'added', beforeLine: null, afterLine: 2, text: '第二行：新规则' },
    { kind: 'added', beforeLine: null, afterLine: 3, text: '第二行补充：禁止夜间登塔' },
    { kind: 'same', beforeLine: 3, afterLine: 4, text: '第三行：钟塔' },
  ]);
  assert.deepEqual(summarizeLineDiff(rows), { added: 2, removed: 1, unchanged: 2 });
});

test('diffLines handles empty before_text (initial canon creation) and identical texts', () => {
  const created = diffLines('', '角色：林暮声\n身份：修表匠');
  assert.deepEqual(summarizeLineDiff(created), { added: 2, removed: 0, unchanged: 0 });

  const unchanged = diffLines('无改动\n第二行', '无改动\r\n第二行');
  assert.deepEqual(summarizeLineDiff(unchanged), { added: 0, removed: 0, unchanged: 2 });
});
