import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const [left, right] = process.argv.slice(2);
assert(left && right, 'Pass two Windows build output directories');
const sha = async (file) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');

async function enumerate(root, relative = '') {
  const entries = await readdir(join(root, relative), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    assert(entry.isDirectory() || entry.isFile(), `Unsupported payload entry: ${name}`);
    if (entry.isDirectory()) files.push(...(await enumerate(root, name)));
    else files.push([name, await sha(join(root, name))]);
  }
  return files;
}

async function inspect(directory) {
  const names = await readdir(directory);
  const installers = names.filter((name) => name.endsWith('-setup.exe'));
  assert.equal(installers.length, 1);
  const backend = Object.fromEntries(await enumerate(join(directory, 'backend')));
  const manifest = JSON.parse(await readFile(join(directory, 'backend-manifest.json'), 'utf8'));
  assert.deepEqual(backend, manifest, 'Staged files differ from the backend manifest');
  return {
    host: await sha(join(directory, 'novelos-desktop.exe')),
    backend,
    installer: await sha(join(directory, installers[0])),
  };
}

const [a, b] = await Promise.all([inspect(left), inspect(right)]);
assert.equal(a.host, b.host, 'Host binaries differ');
assert.deepEqual(a.backend, b.backend, 'Staged backend payloads differ');
console.log(
  JSON.stringify(
    {
      host: a.host,
      verifiedBackendFiles: Object.keys(a.backend).length,
      stagedPayloadsMatch: true,
      installerBytesMatch: a.installer === b.installer,
      installerHashes: [a.installer, b.installer],
    },
    null,
    2,
  ),
);
