import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EditorState } from '@codemirror/state';
import { runScopeHandlers, ViewUpdate } from '@codemirror/view';
import {
  ghostController,
  ghostTextExtension,
  ghostTextField,
} from '../src/ui/ghost-text-extension.ts';
import { scanProseCliches } from '../src/ui/narrative-diagnostics.ts';

// A headless view drives the installed CodeMirror keymap, state field and view plugin.
function editor(t, request, { doc = '门开了。', cursor = 3, readOnly = false } = {}) {
  const view = {
    hasFocus: true,
    composing: false,
    state: EditorState.create({
      doc,
      selection: { anchor: cursor },
      extensions: [ghostTextExtension(request), EditorState.readOnly.of(readOnly)],
    }),
    plugin(plugin) {
      return plugin === ghostController ? controller : null;
    },
    dispatch(spec) {
      const tr = this.state.update(spec);
      const update = ViewUpdate.create(this, tr.state, [tr]);
      this.state = tr.state;
      controller.update(update);
    },
  };
  const controller = ghostController.create(view);
  t.after(() => controller.destroy());
  return {
    view,
    controller,
    ghost: () => view.state.field(ghostTextField),
    key: (key, event = {}) => runScopeHandlers(view, { key, ...event }, 'editor'),
    observe: (event) => ghostController.domEventObservers[event].call(controller, {}, view),
  };
}

test('manual completion previews at the cursor and only plain Tab inserts into the draft', async (t) => {
  const calls = [];
  const { view, key, ghost } = editor(t, async (...context) => {
    calls.push(context);
    return '一条缝';
  });
  assert.equal(key('Tab'), false);
  assert.equal(key('\\', { altKey: true, code: 'Backslash' }), true);
  await Promise.resolve();
  assert.deepEqual(calls, [['门开了', '。']]);
  assert.deepEqual(ghost(), { pos: 3, text: '一条缝' });
  assert.equal(view.state.doc.toString(), '门开了。');
  assert.equal(key('Tab', { shiftKey: true }), false);
  assert.equal(key('Tab'), true);
  assert.equal(view.state.doc.toString(), '门开了一条缝。');
  assert.equal(view.state.selection.main.head, 6);
  assert.equal(ghost(), null);
  assert.equal(key('Tab'), false);
});

test('Escape, typing and cursor movement dismiss both previews and pending responses', async (t) => {
  for (const cancel of [
    ({ key }) => key('Escape'),
    ({ view }) => view.dispatch({ changes: { from: 0, insert: '又' } }),
    ({ view }) => view.dispatch({ selection: { anchor: 1 } }),
  ]) {
    let resolve;
    const e = editor(
      t,
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = e.controller.request();
    cancel(e);
    resolve('迟到的建议');
    await pending;
    assert.equal(e.ghost(), null);
    const fresh = e.controller.request();
    resolve('新建议');
    await fresh;
    assert.equal(e.ghost().text, '新建议');
    cancel(e);
    assert.equal(e.ghost(), null);
    assert.equal(e.key('Tab'), false);
  }
});

test('ghost shortcuts yield to composition, keyCode 229 and an active selection', async (t) => {
  let requests = 0;
  const { view, controller, ghost, key, observe } = editor(t, async () => {
    requests++;
    return '候选';
  });
  for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
    await controller.request();
    assert.equal(ghost().text, '候选');
    assert.equal(key('Tab', ime), false);
    assert.equal(key('Escape', ime), false);
    assert.equal(key('\\', { altKey: true, ...ime }), false);
  }
  await controller.request();
  observe('compositionstart');
  assert.equal(ghost(), null);
  await controller.request();
  assert.equal(key('\\', { altKey: true }), false);
  observe('compositionend');
  view.dispatch({ selection: { anchor: 0, head: 2 } });
  await controller.request();
  assert.equal(requests, 3);
  assert.equal(view.state.doc.toString(), '门开了。');
});

test('read-only and blurred views cannot request or accept a continuation', async (t) => {
  let requests = 0;
  const request = async () => {
    requests++;
    return '续';
  };
  const locked = editor(t, request, { readOnly: true });
  await locked.controller.request();
  assert.equal(locked.key('\\', { altKey: true }), false);
  const blurred = editor(t, request);
  await blurred.controller.request();
  blurred.view.hasFocus = false;
  blurred.observe('blur');
  await blurred.controller.request();
  assert.equal(blurred.key('Tab'), false);
  assert.equal(blurred.ghost(), null);
  assert.equal(requests, 1);
});

test('automatic completion debounces edits and waits for composition to finish', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let requests = 0;
  const e = editor(
    t,
    async () => {
      requests++;
      return '续';
    },
    { doc: '风'.repeat(20), cursor: 20 },
  );
  const type = (text) => {
    const pos = e.view.state.selection.main.head;
    e.view.dispatch({
      changes: { from: pos, insert: text },
      selection: { anchor: pos + text.length },
    });
  };
  type('声');
  t.mock.timers.tick(1000);
  type('停');
  t.mock.timers.tick(1000);
  assert.equal(requests, 0);
  e.observe('compositionstart');
  type('了');
  t.mock.timers.tick(5000);
  assert.equal(requests, 0);
  e.observe('compositionend');
  t.mock.timers.tick(1799);
  assert.equal(requests, 0);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(requests, 1);
  assert.deepEqual(e.ghost(), { pos: 23, text: '续' });
});

test('local diagnostics group repetitions by phrase and use editor offsets', () => {
  const text = '🌙不禁不禁。\n空气仿佛凝固，仿佛。';
  const { hits, total } = scanProseCliches(text);
  assert.equal(total, 4);
  assert.deepEqual(
    hits.map(({ phrase, count, offsets }) => ({ phrase, count, offsets })),
    [
      { phrase: '不禁', count: 2, offsets: [2, 4] },
      { phrase: '空气仿佛凝固', count: 1, offsets: [8] },
      { phrase: '仿佛', count: 1, offsets: [15] },
    ],
  );
  for (const { phrase, offsets, tip } of hits) {
    assert.ok(tip.trim());
    for (const offset of offsets) assert.equal(text.slice(offset, offset + phrase.length), phrase);
  }
});

test('local diagnostics cover the writing checklist and handle clean or empty prose', () => {
  const phrases = [
    '不禁',
    '仿佛',
    '一抹',
    '嘴角勾起',
    '空气仿佛凝固',
    '眼中闪过',
    '淡淡一笑',
    '深吸一口气',
    '心中涌起',
  ];
  const { hits, total } = scanProseCliches(phrases.join('。'));
  assert.equal(total, phrases.length);
  assert.deepEqual(
    hits.map(({ phrase }) => phrase),
    phrases,
  );
  for (const text of ['', '风把桌上的车票吹到了门边。']) {
    assert.deepEqual(scanProseCliches(text), { hits: [], total: 0 });
  }
});
