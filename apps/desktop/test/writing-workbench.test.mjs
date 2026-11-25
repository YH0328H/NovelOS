import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  countManuscriptStats,
  diffManuscript,
  locateQuoteRange,
  summarizeContextManifest,
} from '../src/writing-workbench.ts';

test('countManuscriptStats counts Chinese/English characters and non-empty paragraphs', () => {
  const stats = countManuscriptStats('时锁城的钟塔停在午夜。\n\n林暮声抬头看了一眼。  ');
  assert.equal(stats.paragraphs, 2);
  assert.equal(stats.nonSpaceChars, 21);
  assert.equal(stats.totalChars, 25);
});

test('locateQuoteRange finds exact substring and cycles multiple occurrences', () => {
  const text = '钟塔停了。钟塔停了。';
  assert.deepEqual(locateQuoteRange(text, '钟塔停了', 0), {
    start: 0,
    end: 4,
    occurrences: 2,
    matchIndex: 0,
  });
  assert.deepEqual(locateQuoteRange(text, '钟塔停了', 1), {
    start: 5,
    end: 9,
    occurrences: 2,
    matchIndex: 1,
  });
  assert.deepEqual(locateQuoteRange(text, '钟塔停了', 2), {
    start: 0,
    end: 4,
    occurrences: 2,
    matchIndex: 0,
  });
  assert.equal(locateQuoteRange(text, '不存在的句子'), null);
  assert.equal(locateQuoteRange(text, ''), null);
});

test('diffManuscript isolates changed middle segment without corrupting shared head/tail', () => {
  const diff = diffManuscript('林暮声走进钟塔。', '林暮声快步走进旧钟塔。');
  assert.equal(diff.older.prefix, '林暮声');
  assert.equal(diff.older.changed, '走进');
  assert.equal(diff.older.suffix, '钟塔。');
  assert.equal(diff.current.prefix, '林暮声');
  assert.equal(diff.current.changed, '快步走进旧');
  assert.equal(diff.current.suffix, '钟塔。');
});

test('summarizeContextManifest aggregates L1-L4 layers, omissions, conflicts, and withheld facts', () => {
  const digest = summarizeContextManifest(
    {
      project_id: 'p1',
      branch_id: 'b1',
      byte_budget: 24576,
      bytes_used: 12288,
      omitted: [
        {
          layer: 'L4',
          authority: 'branch_draft',
          reason: 'prior_manuscript',
          chapter_version: 1,
          source_id: 'c0',
          source_version: 1,
          updated_at: '2026-11-25T00:00:00Z',
          omission: 'budget',
        },
      ],
      conflicts: [
        { kind: 'version_conflict', entity_id: 'e1', canon_version: 1, draft_version: 2 },
      ],
      viewpoint: { withheld_facts: 3 },
      knowledge_pack: { id: 'kp1', version: 2, name: '钟表史料' },
      version_fingerprint: 'fp',
    },
    [
      {
        layer: 'L1',
        authority: 'applied_canon',
        reason: 'project_core',
        source_id: 'core',
        source_version: 1,
        updated_at: '2026-11-25T00:00:00Z',
      },
      {
        layer: 'L2',
        authority: 'author_style',
        reason: 'style_profile',
        source_id: 'st1',
        source_version: 1,
        updated_at: '2026-11-25T00:00:00Z',
      },
      {
        layer: 'L4',
        authority: 'verified_research',
        reason: 'related_research',
        source_id: 'r1',
        source_version: 1,
        updated_at: '2026-11-25T00:00:00Z',
      },
    ],
  );
  assert.equal(digest.budgetPercent, 50);
  assert.equal(digest.totalSources, 3);
  assert.deepEqual(
    digest.layers.map((item) => [item.layer, item.count]),
    [
      ['L1', 1],
      ['L2', 1],
      ['L3', 0],
      ['L4', 1],
    ],
  );
  assert.equal(digest.omittedCount, 1);
  assert.equal(digest.conflictCount, 1);
  assert.equal(digest.withheldFacts, 3);
  assert.equal(digest.knowledgePackName, '钟表史料 · v2');
});
