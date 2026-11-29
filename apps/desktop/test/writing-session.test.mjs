import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

let server;
let writer;
let goal;
let rewind;
before(async () => {
  server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, watch: null },
  });
  [writer, goal, rewind] = await Promise.all([
    server.ssrLoadModule('/src/ChapterWriter.tsx'),
    server.ssrLoadModule('/src/ui/GoalBar.tsx'),
    server.ssrLoadModule('/src/ui/RewindOverlay.tsx'),
  ]);
});
after(async () => server?.close());

test('chapter autosave debounces for 2.5 seconds and rechecks composition before saving', () => {
  const queued = new Map();
  const clock = {
    setTimeout(callback, delay) {
      assert.equal(delay, 2500);
      queued.set(queued.size + 1, callback);
      return queued.size;
    },
    clearTimeout(id) {
      queued.delete(id);
    },
  };
  let composing = false;
  let saves = 0;
  const schedule = () =>
    writer.scheduleManuscriptAutosave(
      clock,
      () => !composing,
      () => saves++,
    );
  const cancel = schedule();
  cancel();
  assert.equal(queued.size, 0);
  schedule();
  composing = true;
  queued.get(1)();
  assert.equal(saves, 0);
  queued.clear();
  composing = false;
  schedule();
  queued.get(1)();
  assert.equal(saves, 1);
});

test('daily goal accepts positive integers and daily net growth rolls over by local date', () => {
  assert.equal(goal.parseWritingGoal('3000'), 3000);
  for (const invalid of ['', '0', '-1', '1.5', '3e3']) {
    assert.equal(goal.parseWritingGoal(invalid), undefined);
  }
  const beforeMidnight = new Date(2026, 10, 29, 23, 59);
  const afterMidnight = new Date(2026, 10, 30, 0, 1);
  const first = goal.updateWritingProgress(undefined, 1240, beforeMidnight);
  assert.deepEqual(goal.updateWritingProgress(first, -40, beforeMidnight), {
    day: '2026-11-29',
    net: 1200,
  });
  assert.deepEqual(goal.updateWritingProgress(first, 5, afterMidnight), {
    day: '2026-11-30',
    net: 5,
  });
});

test('rewind modes are independent and a failed version restore never resets the conversation', async () => {
  const calls = [];
  const restore = async () => {
    calls.push('files');
  };
  const reset = async () => {
    calls.push('conversation');
  };
  await rewind.executeRewind('files', restore, reset);
  assert.deepEqual(calls.splice(0), ['files']);
  await rewind.executeRewind('conversation', restore, reset);
  assert.deepEqual(calls.splice(0), ['conversation']);
  await rewind.executeRewind('both', restore, reset);
  assert.deepEqual(calls.splice(0), ['files', 'conversation']);
  await assert.rejects(
    rewind.executeRewind(
      'both',
      async () => {
        throw new Error('conflict');
      },
      reset,
    ),
    /conflict/,
  );
  assert.deepEqual(calls, []);
});
