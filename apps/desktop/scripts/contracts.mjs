import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import openapiTS, { astToString } from 'openapi-typescript';

const backend = new URL('../../backend/', import.meta.url);
const shared = new URL('../../../packages/shared-types/', import.meta.url);
const python =
  process.env.NOVELOS_PYTHON ?? fileURLToPath(new URL('.venv/Scripts/python.exe', backend));
const schema = JSON.parse(
  execFileSync(python, ['-m', 'novelos_api.export_openapi'], {
    cwd: fileURLToPath(backend),
    encoding: 'utf8',
  }),
);
const generated = astToString(await openapiTS(schema, { alphabetize: true }));
const outputs = {
  'openapi.json': `${JSON.stringify(schema, null, 2)}\n`,
  'api.d.ts': `// Generated from openapi.json; do not edit.\n${generated}`,
};

for (const [name, content] of Object.entries(outputs)) {
  const file = new URL(name, shared);
  if (process.argv.includes('--check')) {
    if (readFileSync(file, 'utf8').replaceAll('\r\n', '\n') !== content) {
      console.error(`Contract drift: ${name}`);
      process.exitCode = 1;
    }
  } else {
    writeFileSync(file, content, 'utf8');
  }
}
