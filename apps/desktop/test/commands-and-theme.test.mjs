import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildBaseCommands,
  filterRegistryCommands,
  GO_SHORTCUTS,
  isBlockedShortcutChord,
  isEditableTarget,
  isImeComposing,
} from '../src/ui/commands.ts';
import {
  COCKPIT_MODES,
  computeNextQuickTheme,
  cycleSkin,
  nextCockpitMode,
  resolveTheme,
  THEME_SKINS,
} from '../src/ui/theme.ts';

test('IME composition guard ignores composing and keyCode 229 events', () => {
  assert.equal(isImeComposing({ key: 'a', isComposing: true }), true);
  assert.equal(isImeComposing({ key: 'Process', keyCode: 229 }), true);
  assert.equal(isImeComposing({ key: 'k', ctrlKey: true, isComposing: false, keyCode: 75 }), false);
});

test('Windows Chinese IME and system conflict chords are blocked', () => {
  for (const chord of ['Ctrl+Space', 'Shift', 'Ctrl+.', 'Ctrl+Shift+F', 'Alt+A', 'Ctrl+Alt+S']) {
    assert.equal(isBlockedShortcutChord(chord), true, `Expected ${chord} to be blocked`);
  }
  assert.equal(isBlockedShortcutChord('Ctrl+K'), false);
  assert.equal(isBlockedShortcutChord('Alt+R'), false);
  assert.equal(isBlockedShortcutChord('Ctrl+Shift+L'), false);
});

test('Editable target detection disables single-key shortcuts inside inputs and editors', () => {
  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true);
  assert.equal(isEditableTarget({ tagName: 'textarea' }), true);
  assert.equal(isEditableTarget({ tagName: 'SELECT' }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isEditableTarget({ tagName: 'BUTTON' }), false);
  assert.equal(isEditableTarget(null), false);
});

test('CommandRegistry exposes Cockpit actions, 3 integrated Theme Studio skins, and @/> filters', () => {
  const commands = buildBaseCommands('writing');
  const skins = filterRegistryCommands(commands, '>皮肤');
  assert.equal(skins.length, THEME_SKINS.length);

  const rewind = filterRegistryCommands(commands, '>rewind');
  assert.ok(rewind.some((item) => item.id === 'action:rewind'));

  const sidechat = filterRegistryCommands(commands, '>sidechat');
  assert.ok(sidechat.some((item) => item.id === 'action:sidechat'));

  const pagesOnly = filterRegistryCommands(commands, '@审批');
  assert.ok(pagesOnly.some((item) => item.route === 'approvals'));
  assert.ok(pagesOnly.every((item) => item.kind === 'navigate'));

  assert.equal(GO_SHORTCUTS.w, 'writing');
  assert.equal(GO_SHORTCUTS.a, 'approvals');
  assert.equal(GO_SHORTCUTS.o, 'overview');
});

test('Theme Studio skins and Cockpit modes cycle deterministically', () => {
  assert.equal(THEME_SKINS.length, 3);
  assert.equal(cycleSkin('origami-metal'), 'neon-flow');
  assert.equal(cycleSkin('neon-flow'), 'editorial-cinema');
  assert.equal(cycleSkin('editorial-cinema'), 'origami-metal');

  assert.equal(COCKPIT_MODES.length, 3);
  assert.equal(nextCockpitMode('plan'), 'write');
  assert.equal(nextCockpitMode('write'), 'review');
  assert.equal(nextCockpitMode('review'), 'plan');
});

test('computeNextQuickTheme reverts to system when toggling back to OS scheme', () => {
  assert.equal(resolveTheme('system', 'dark'), 'dark');
  assert.equal(computeNextQuickTheme('system', 'dark'), 'light');
  assert.equal(computeNextQuickTheme('light', 'dark'), 'system');
  assert.equal(computeNextQuickTheme('system', 'light'), 'dark');
  assert.equal(computeNextQuickTheme('dark', 'light'), 'system');
  assert.equal(computeNextQuickTheme('dark', 'dark'), 'light');
});
