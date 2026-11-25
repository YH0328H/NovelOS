import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, readdir, rename, writeFile, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [id, first, upgrade] = process.argv.slice(2);
assert.ok(first && upgrade, 'Pass the QA suffix and two installer paths');
assert.match(id ?? '', /^[a-z0-9][a-z0-9-]{0,39}$/);
const root = fileURLToPath(new URL('../../../.cache/windows-release/', import.meta.url));
const run = join(root, `lifecycle-${id}-${randomUUID().slice(0, 8)}`);
const install = join(run, 'install');
const profile = join(process.env.LOCALAPPDATA, `com.novelos.desktop.qa.${id}`);
const prefix = `NovelOS QA ${id}_`;
const artifacts = [first, upgrade].map((p) => resolve(p));
assert.ok(artifacts.every((p) => p.startsWith(root) && p.split(/[\\/]/).pop().startsWith(prefix)));
assert.notEqual(...artifacts);
await assert.rejects(access(join(profile, 'identity')), { code: 'ENOENT' });
await mkdir(run);
const result = [];

const sha256 = async (file) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');

async function validateInstalledPayload(artifact, executable, backend) {
  const directory = dirname(artifact);
  assert.equal(await sha256(executable), await sha256(join(directory, 'novelos-desktop.exe')));
  const expected = JSON.parse(await readFile(join(directory, 'backend-manifest.json'), 'utf8'));
  async function walk(relative = '') {
    const contents = await readdir(join(backend, relative), { withFileTypes: true });
    const paths = [];
    for (const entry of contents) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      assert(entry.isDirectory() || entry.isFile(), `Unexpected installed entry: ${name}`);
      if (entry.isDirectory()) paths.push(...(await walk(name)));
      else {
        assert.equal(await sha256(join(backend, name)), expected[name], `Installed bytes: ${name}`);
        paths.push(name);
      }
    }
    return paths;
  }
  assert.deepEqual((await walk()).sort(), Object.keys(expected).sort());
  return Object.keys(expected).length;
}

function wait(child) {
  return new Promise((ok, fail) => {
    child.once('error', fail);
    child.once('exit', (code) => ok(code));
  });
}

async function installer(exe, args) {
  const child = spawn(exe, args, { windowsHide: true, windowsVerbatimArguments: true });
  assert.equal(await wait(child), 0);
}

async function eventually(check) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await pause(200);
  }
  throw new Error('Timed out waiting for installed app');
}

function installedBackendPid(hostPid, backend) {
  assert.ok(Number.isSafeInteger(hostPid) && hostPid > 0);
  const query = `$ErrorActionPreference = 'Stop'; Get-CimInstance Win32_Process -Filter "ParentProcessId = ${hostPid} AND Name = 'python.exe'" | Select-Object ProcessId, ExecutablePath | ConvertTo-Json -Compress`;
  const processInfo = JSON.parse(
    execFileSync('powershell.exe', ['-NoProfile', '-Command', query], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 10000,
    }),
  );
  assert.equal(processInfo.ExecutablePath.toLowerCase(), join(backend, 'python.exe').toLowerCase());
  assert.ok(Number.isSafeInteger(processInfo.ProcessId) && processInfo.ProcessId > 0);
  process.kill(processInfo.ProcessId, 0);
  return processInfo.ProcessId;
}

async function app(executable, check, observeBackend) {
  const reservation = createServer().listen(0, '127.0.0.1');
  await new Promise((ok, fail) => reservation.once('listening', ok).once('error', fail));
  const { port } = reservation.address();
  await new Promise((ok) => reservation.close(ok));
  const child = spawn(executable, [], {
    cwd: install,
    windowsHide: true,
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: join(run, `webview-${randomUUID()}`),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
    },
  });
  const exit = wait(child);
  exit.catch(() => {});
  let ws;
  let backendPid;
  try {
    const tab = await eventually(async () => {
      if (child.exitCode !== null) throw new Error(`Desktop exited ${child.exitCode}`);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
          signal: AbortSignal.timeout(900),
        });
        return (await response.json()).find((t) => t.url.startsWith('http://tauri.localhost/'));
      } catch {
        return false;
      }
    });
    ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((ok, fail) => {
      ws.onopen = ok;
      ws.onerror = fail;
    });
    let serial = 0;
    function evaluate(expression) {
      return new Promise((ok, fail) => {
        const id = ++serial;
        const timer = setTimeout(() => fail(new Error('WebView evaluation timed out')), 15000);
        function message(event) {
          const packet = JSON.parse(event.data);
          if (packet.id !== id) return;
          clearTimeout(timer);
          ws.removeEventListener('message', message);
          if (packet.result?.exceptionDetails) fail(new Error(packet.result.result.description));
          else ok(packet.result?.result?.value);
        }
        ws.addEventListener('message', message);
        ws.send(
          JSON.stringify({
            id,
            method: 'Runtime.evaluate',
            params: { expression, awaitPromise: true, returnByValue: true },
          }),
        );
      });
    }
    await eventually(() => evaluate('typeof window.__TAURI__?.core?.invoke === "function"'));
    const invoke = (action, request) =>
      evaluate(
        `window.__TAURI__.core.invoke('desktop_identity',${JSON.stringify({ action, request })}).catch(String)`,
      );
    await check(invoke);
    if (observeBackend) backendPid = installedBackendPid(child.pid, observeBackend);
  } finally {
    ws?.close();
    child.kill();
    await exit;
  }
  if (backendPid) {
    await eventually(() => {
      try {
        process.kill(backendPid, 0);
        return false;
      } catch (error) {
        if (error.code === 'ESRCH') return true;
        throw error;
      }
    });
    result.push('forced host termination reclaimed the active bundled backend');
  }
}

await installer(artifacts[0], ['/S', `/D=${install}`]);
const files = await readdir(install);
const executable = join(
  install,
  files.find((file) => /novelos-desktop\.exe$/i.test(file)),
);
const uninstall = join(
  install,
  files.find((file) => /^uninstall\.exe$/i.test(file)),
);
const backend = join(install, 'backend');
result.push(
  `installed host and ${await validateInstalledPayload(artifacts[0], executable, backend)} backend files match staged SHA-256`,
);
const expectedDraft = { version: 1, content: 'Synthetic release acceptance draft' };
const media = process.env.NOS_MEDIA_FIXTURES
  ? {
      id: randomUUID(),
      mime: 'image/png',
      base64: (await readFile(join(process.env.NOS_MEDIA_FIXTURES, 'fog_harbor_map.png'))).toString(
        'base64',
      ),
    }
  : undefined;
let scope;
await app(
  executable,
  async (call) => {
    const session = await call('begin');
    assert.equal(session?.active, true, JSON.stringify(session));
    const rpc = (op, fields) => call('workspace', { op, ...fields });
    const created = await rpc('project.create', {
      name: 'Synthetic install',
      commandId: randomUUID(),
    });
    scope = { projectId: created.project_id, branchId: created.branch_id };
    assert.ok(scope.projectId && scope.branchId, JSON.stringify(created));
    await rpc('draft.save', {
      ...scope,
      content: expectedDraft.content,
      expected: 0,
      commandId: randomUUID(),
    });
    assert.deepEqual(await rpc('draft.current', scope), expectedDraft);
    if (media) {
      assert.deepEqual(
        await rpc('asset.import', { ...scope, commandId: media.id, base64: media.base64 }),
        {
          id: media.id,
          version: 1,
          mime: media.mime,
        },
      );
    }
  },
  process.env.NOS_VERIFY_BACKEND_JOB === '1' ? backend : undefined,
);
result.push('install / bundled backend session / draft save');

const versionBefore = await readFile(executable);
await installer(artifacts[1], ['/S', `/D=${install}`]);
assert.notDeepEqual(await readFile(executable), versionBefore);
result.push(
  `upgraded host and ${await validateInstalledPayload(artifacts[1], executable, backend)} backend files match staged SHA-256`,
);
const confirmDraft = async (call) => {
  assert.equal(await call('workspace', { op: 'project.list' }), 'SESSION_REQUIRED');
  assert.equal((await call('begin')).active, true);
  assert.deepEqual(await call('workspace', { op: 'draft.current', ...scope }), expectedDraft);
  if (media) {
    assert.deepEqual(
      await call('workspace', { op: 'asset.read', ...scope, assetId: media.id, version: 1 }),
      {
        mime: media.mime,
        base64: media.base64,
      },
    );
  }
};
await app(executable, confirmDraft);
result.push('in-place upgrade / fresh session / preserved draft');
if (media) result.push('bundled backend media import and byte-for-byte read after upgrade');

const config = join(backend, 'alembic.ini');
const injected = join(backend, 'unexpected-qa.txt');
const original = await readFile(config);
const deny = async (call) => assert.equal(await call('begin'), 'IDENTITY_UNAVAILABLE');
try {
  await writeFile(
    config,
    Buffer.concat([original, Buffer.from('\n# Synthetic integrity fixture\n')]),
  );
  await app(executable, deny);
} finally {
  await writeFile(config, original);
}
const detached = join(run, 'alembic-original.ini');
await rename(config, detached);
try {
  await app(executable, deny);
} finally {
  await rename(detached, config);
}
await writeFile(injected, 'synthetic extra file', { flag: 'wx' });
try {
  await app(executable, deny);
} finally {
  await unlink(injected);
}
await app(executable, confirmDraft);
result.push('modified / missing / unexpected backend file denied; clean restore works');

const authorRoot = join(profile, 'identity', 'authors');
const [author] = await readdir(authorRoot);
assert.match(author, /^[a-f0-9-]{36}$/);
const data = join(authorRoot, author, 'projects.sqlite3');
const database = await readFile(data);
await installer(uninstall, ['/S']);
await eventually(async () =>
  access(executable).then(
    () => false,
    (error) => error.code === 'ENOENT',
  ),
);
await assert.rejects(access(join(backend, 'python.exe')), { code: 'ENOENT' });
assert.deepEqual(await readFile(data), database);
result.push('uninstall removed executable and runtime; author database preserved byte-for-byte');
await writeFile(join(run, 'result.json'), JSON.stringify(result, null, 2));
console.log(result.join('\n'));
