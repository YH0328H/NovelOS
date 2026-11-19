import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('Starter HTML points to the existing React mount entry', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const entry = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
  assert.match(html, /<div id="root"><\/div>/);
  assert.match(html, /type="module" src="\/src\/main\.tsx"/);
  assert.match(entry, /getElementById\(['"]root['"]\)/);
});
