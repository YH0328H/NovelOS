import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordHref, storyRoute, storyTarget } from '../src/workspace-navigation.ts';

test('recordHref and storyTarget round-trip scoped story and research deep links', () => {
  const target = {
    id: '11111111-2222-4333-8444-555555555555',
    version: 3,
    projectId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    branchId: 'ffffffff-0000-4111-8222-333333333333',
  };

  const storyHash = recordHref(storyRoute.character, target);
  assert.ok(storyHash.startsWith('#/characters?'));
  assert.deepEqual(storyTarget(storyHash), target);

  const researchHash = recordHref('research', target);
  assert.ok(researchHash.startsWith('#/research?'));
  assert.deepEqual(storyTarget(researchHash), target);
});

test('storyTarget rejects malformed ids, invalid versions, and partial scope parameters', () => {
  assert.equal(storyTarget('#/research?id=not-a-uuid&version=1'), undefined);
  assert.equal(
    storyTarget('#/research?id=11111111-2222-4333-8444-555555555555&version=0'),
    undefined,
  );
  assert.equal(
    storyTarget(
      '#/research?id=11111111-2222-4333-8444-555555555555&version=1&projectId=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    ),
    undefined,
  );
});
