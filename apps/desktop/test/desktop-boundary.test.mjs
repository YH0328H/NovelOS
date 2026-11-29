import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('Tauri grants only the desktop identity command to local application webviews', () => {
  const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url)));
  assert.equal(config.build.devUrl, 'http://127.0.0.1:1420');
  assert.equal(config.app.windows.length, 1);
  assert.deepEqual(config.app.security.capabilities, ['desktop-identity']);
  assert.equal(config.app.withGlobalTauri, true);
  const capability = JSON.parse(
    readFileSync(new URL('../src-tauri/capabilities/desktop-identity.json', import.meta.url)),
  );
  assert.equal(capability.local, true);
  assert.equal(capability.remote, undefined);
  assert.deepEqual(capability.permissions, ['allow-desktop-identity']);
  assert.deepEqual(capability.webviews, ['main', 'workspace-*']);
  assert.equal(config.bundle.active, false);
  assert.match(config.app.security.csp, /default-src 'self'/);
  assert.match(config.app.security.csp, /style-src 'self' 'unsafe-inline'/);
  assert.doesNotMatch(config.app.security.csp, /script-src/);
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

test('stream frames use the requesting WebView IPC channel without an app event broadcast', () => {
  const host = readFileSync(new URL('../src-tauri/src/identity.rs', import.meta.url), 'utf8');
  assert.match(host, /id\.channel_on\(webview\.as_ref\(\)\.clone\(\)\)/);
  assert.match(host, /channel\.send\(value\)/);
  assert.doesNotMatch(host, /\.emit(?:_to)?\(/);
});
