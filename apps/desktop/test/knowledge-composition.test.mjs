import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeKnowledgeMembers } from '../src/knowledge-composition.ts';

test('pack composition preserves pinned versions until an author resolves conflicts', () => {
  const pinned = { id: 'shared', version: 1 };
  const newer = { id: 'shared', version: 2 };
  const identical = { id: 'duplicate', version: 3 };
  const incoming = { id: 'new', version: 1 };
  const result = composeKnowledgeMembers([pinned, identical], [newer, identical, incoming]);
  assert.deepEqual(result.members, [pinned, identical, incoming]);
  assert.deepEqual(result.conflicts, [{ existing: pinned, incoming: newer }]);
});
