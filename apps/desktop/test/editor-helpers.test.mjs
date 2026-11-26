import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  detectEditorTrigger,
  extractContextEntities,
  filterMentionEntities,
  filterSlashBeats,
  findEntityMatches,
  mergeAiPatchIntoDraft,
} from '../src/ui/editor-helpers.ts';

test('extractContextEntities prioritizes L1 applied canon over draft entries of the same name', () => {
  const entities = extractContextEntities({
    manifest: {
      project_id: 'p1',
      branch_id: 'b1',
      byte_budget: 24576,
      bytes_used: 1200,
      omitted: [],
      version_fingerprint: 'fp',
    },
    components: [
      {
        layer: 'L3',
        authority: 'branch_draft',
        reason: 'arc_character',
        source_id: 'c-draft',
        source_version: 2,
        updated_at: '2026-11-26T00:00:00Z',
        content: {
          kind: 'character',
          title: '林暮声',
          notes: '草稿版备注',
          order: null,
          references: {},
        },
      },
      {
        layer: 'L1',
        authority: 'applied_canon',
        reason: 'entity_canon',
        entity_id: 'e1',
        source_id: 'c-canon',
        source_version: 5,
        updated_at: '2026-11-26T00:00:00Z',
        content: { title: '林暮声', text: '正史确认：钟塔守夜修表匠' },
      },
      {
        layer: 'L4',
        authority: 'verified_research',
        reason: 'related_research',
        source_id: 'r1',
        source_version: 1,
        updated_at: '2026-11-26T00:00:00Z',
        content: {
          title: '天文钟擒纵机构',
          citation: '机械史志',
          excerpt: '利用重力摆锤控制齿轮周期。',
          confidence: 0.9,
        },
      },
    ],
  });

  assert.equal(entities.length, 2);
  const lin = entities.find((e) => e.name === '林暮声');
  assert.ok(lin);
  assert.equal(lin.layer, 'L1');
  assert.equal(lin.version, 5);
  assert.match(lin.summary, /正史确认/);
});

test('findEntityMatches locates non-overlapping occurrences with base offset', () => {
  const entities = [
    {
      id: '1',
      name: '时锁城钟塔',
      kindLabel: '正史实体',
      layer: 'L1',
      authority: 'applied_canon',
      version: 1,
      summary: '地标',
    },
    {
      id: '2',
      name: '钟塔',
      kindLabel: '正史实体',
      layer: 'L1',
      authority: 'applied_canon',
      version: 1,
      summary: '短名',
    },
  ];
  const matches = findEntityMatches('在时锁城钟塔旁还有一座钟塔。', entities, 100);
  assert.equal(matches.length, 2);
  assert.equal(matches[0].entity.name, '时锁城钟塔');
  assert.equal(matches[0].from, 101);
  assert.equal(matches[1].entity.name, '钟塔');
  assert.equal(matches[1].from, 111);
});

test('detectEditorTrigger recognizes line-start / slash beats and inline @ mentions', () => {
  const slash = detectEditorTrigger('第一段\n/冲突', 7);
  assert.deepEqual(slash, { kind: 'slash', from: 4, to: 7, query: '冲突' });
  assert.ok(filterSlashBeats('冲突').some((item) => item.id === 'conflict-beat'));

  // Slash mid-sentence (not line start) should not trigger
  assert.equal(detectEditorTrigger('时间/地点', 5), null);

  const mention = detectEditorTrigger('他望向 @林暮', 7);
  assert.deepEqual(mention, { kind: 'mention', from: 4, to: 7, query: '林暮' });
  assert.equal(
    filterMentionEntities(
      [
        {
          id: '1',
          name: '林暮声',
          kindLabel: '人物',
          layer: 'L1',
          authority: 'applied_canon',
          version: 1,
          summary: '',
        },
      ],
      '林暮',
    ).length,
    1,
  );
});

test('mergeAiPatchIntoDraft merges cleanly into draft without mutating empty/selection edge cases', () => {
  assert.equal(mergeAiPatchIntoDraft('第一段。', '第二段。', 'append'), '第一段。\n\n第二段。');
  assert.equal(
    mergeAiPatchIntoDraft('林暮声走进旧钟塔。', '快步踏入', 'replace_selection', {
      from: 3,
      to: 5,
    }),
    '林暮声快步踏入旧钟塔。',
  );
  assert.equal(mergeAiPatchIntoDraft('旧草稿', '全新草稿', 'replace_all'), '全新草稿');
});
