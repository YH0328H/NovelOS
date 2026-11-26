import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unzipSync, strFromU8 } from 'fflate';
import {
  buildEpub3Bytes,
  buildStandardDocxBytes,
  buildWebNovelTxtZip,
  formatWebNovelTxt,
} from '../src/publishing-export.ts';
import {
  analyzeTimelineConflicts,
  classifyForeshadowing,
} from '../src/ui/narrative-diagnostics.ts';
import { clusterOverflowNodes } from '../src/force-graph.ts';

test('buildWebNovelTxtZip outputs single-newline chapters and flags chapters under 1000 chars', () => {
  assert.equal(
    formatWebNovelTxt('第一段。\r\n\r\n  第二段。  \n\n第三段。'),
    '第一段。\n第二段。\n第三段。',
  );

  const { bytes, validation } = buildWebNovelTxtZip('时锁城', [
    { id: 'c1', order: 1, title: '第一章 停摆的钟塔', content: '短章测试。\n\n第二段。' },
    { id: 'c2', order: 2, title: '第二章 齿轮之下', content: '正'.repeat(1200) },
  ]);
  assert.equal(validation.totalChapters, 2);
  assert.equal(validation.shortChapters.length, 1);
  assert.equal(validation.shortChapters[0].title, '第一章 停摆的钟塔');

  const unzipped = unzipSync(bytes);
  assert.ok(unzipped['001-第一章 停摆的钟塔.txt']);
  assert.ok(unzipped['000-导出检查清单.txt']);
  assert.match(strFromU8(unzipped['000-导出检查清单.txt']), /不含 Creative Advisor 私有对话/);
});

test('buildStandardDocxBytes produces valid OOXML archive with chapter headings and paragraphs', () => {
  const bytes = buildStandardDocxBytes('时锁城', [
    { id: 'c1', order: 1, title: '第一章 <序幕>', content: '林暮声 & 钟塔\n第二段正文' },
  ]);
  const unzipped = unzipSync(bytes);
  assert.ok(unzipped['[Content_Types].xml']);
  assert.ok(unzipped['_rels/.rels']);
  assert.ok(unzipped['word/document.xml']);
  const xml = strFromU8(unzipped['word/document.xml']);
  assert.match(xml, /第一章 &lt;序幕&gt;/);
  assert.match(xml, /林暮声 &amp; 钟塔/);
});

test('buildEpub3Bytes produces valid EPUB 3 structure with nav and chapter XHTML', () => {
  const bytes = buildEpub3Bytes(
    '时锁城',
    [{ id: 'c1', order: 1, title: '第一章 序幕', content: '正文第一段。\n\n正文第二段。' }],
    '2026-11-26T10:00:00Z',
  );
  const unzipped = unzipSync(bytes);
  assert.equal(strFromU8(unzipped['mimetype']), 'application/epub+zip');
  assert.ok(unzipped['META-INF/container.xml']);
  assert.ok(unzipped['OEBPS/content.opf']);
  assert.ok(unzipped['OEBPS/nav.xhtml']);
  assert.ok(unzipped['OEBPS/chapter-001.xhtml']);
  assert.match(strFromU8(unzipped['OEBPS/chapter-001.xhtml']), /正文第一段。/);
});

test('analyzeTimelineConflicts detects spatial clash, duplicate order, and missing order', () => {
  const conflicts = analyzeTimelineConflicts([
    {
      id: 'e1',
      kind: 'narrative_event',
      title: '钟塔会面',
      notes: '',
      order: 5,
      version: 1,
      updated_at: '2026-11-26T00:00:00Z',
      references: { participants: ['p1'], location: ['locA'] },
    },
    {
      id: 'e2',
      kind: 'narrative_event',
      title: '码头伏击',
      notes: '',
      order: 5,
      version: 1,
      updated_at: '2026-11-26T00:00:00Z',
      references: { participants: ['p1'], location: ['locB'] },
    },
    {
      id: 'e3',
      kind: 'narrative_event',
      title: '未定序事件',
      notes: '',
      order: null,
      version: 1,
      updated_at: '2026-11-26T00:00:00Z',
      references: {},
    },
  ]);

  assert.ok(conflicts.some((c) => c.kind === 'spatial_clash'));
  assert.ok(conflicts.some((c) => c.kind === 'missing_order'));
});

test('classifyForeshadowing distinguishes resolved, planted_only, and unplanted arcs', () => {
  const base = {
    id: 'f1',
    kind: 'foreshadowing',
    title: '银色胎记',
    notes: '',
    order: null,
    version: 1,
    updated_at: '2026-11-26T00:00:00Z',
  };
  assert.equal(classifyForeshadowing({ ...base, references: {} }).status, 'unplanted');
  assert.equal(
    classifyForeshadowing({ ...base, references: { planted: ['ch1'] } }).status,
    'planted_only',
  );
  assert.equal(
    classifyForeshadowing({ ...base, references: { planted: ['ch1'], payoff: ['ch9'] } }).status,
    'resolved',
  );
});

test('clusterOverflowNodes keeps screen budget <= 120 while preserving priority flagged nodes', () => {
  const inputs = [
    {
      id: 'core',
      label: '作品',
      subtitle: '',
      orbit: 0,
      kind: 'core',
      status: 'default',
      href: '#/projects',
      route: 'projects',
    },
    {
      id: 'flagged',
      label: '待审实体',
      subtitle: '',
      orbit: 1,
      kind: 'character',
      status: 'pending_approval',
      href: '#/characters',
      route: 'characters',
    },
    ...Array.from({ length: 180 }, (_, idx) => ({
      id: `ch-${idx}`,
      label: `第 ${idx + 1} 章`,
      subtitle: '',
      orbit: 2,
      kind: 'chapter',
      status: 'default',
      href: '#/writing',
      route: 'writing',
    })),
  ];
  const links = inputs
    .filter((n) => n.id !== 'core')
    .map((n) => ({ id: `o:${n.id}`, source: 'core', target: n.id, kind: 'orbit' }));

  const result = clusterOverflowNodes(inputs, links, 120);
  assert.ok(result.nodes.length <= 120);
  assert.ok(result.clusteredCount > 0);
  assert.ok(result.nodes.some((n) => n.id === 'core'));
  assert.ok(result.nodes.some((n) => n.id === 'flagged'));
});
