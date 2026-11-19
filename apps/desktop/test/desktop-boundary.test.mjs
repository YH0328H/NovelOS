import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('Tauri starts from loopback and grants no application or remote IPC permissions', () => {
  const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url)));
  assert.equal(config.build.devUrl, 'http://127.0.0.1:1420');
  assert.equal(config.app.windows.length, 1);
  assert.deepEqual(config.app.security.capabilities, []);
  assert.equal(config.app.withGlobalTauri, undefined);
  assert.equal(config.bundle.active, false);
  assert.match(config.app.security.csp, /default-src 'self'/);
  const connect = config.app.security.devCsp
    .split('; ')
    .find((rule) => rule.startsWith('connect-src'));
  assert.deepEqual(connect?.split(' '), [
    'connect-src',
    "'self'",
    'ws://127.0.0.1:1420',
    'http://127.0.0.1:8000',
    'http://127.0.0.1:18000',
  ]);
});
