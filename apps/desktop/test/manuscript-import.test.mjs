import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_CHAPTER_CONTENT_BYTES,
  splitManuscriptChapters,
} from '../src/manuscript-import.ts';

test('splitManuscriptChapters splits Chinese chapters and preserves preface', () => {
  const sample = [
    '\uFEFF这是一段楔子。',
    '',
    '第一章 钟塔停摆',
    '林暮声推开木门。',
    '',
    '第二章 雾港来信',
    '苏未央递出一张旧票。',
  ].join('\r\n');
  const chapters = splitManuscriptChapters(sample, { rule: 'auto', startOrder: 1 });
  assert.equal(chapters.length, 3);
  assert.equal(chapters[0].title, '序章');
  assert.equal(chapters[0].order, 1);
  assert.equal(chapters[0].content, '这是一段楔子。');
  assert.equal(chapters[1].title, '第一章 钟塔停摆');
  assert.equal(chapters[1].order, 2);
  assert.equal(chapters[1].content, '林暮声推开木门。');
  assert.equal(chapters[2].title, '第二章 雾港来信');
  assert.equal(chapters[2].order, 3);
  assert.equal(chapters[2].content, '苏未央递出一张旧票。');
});

test('splitManuscriptChapters supports Markdown headings and single-chapter mode', () => {
  const md = '# 序幕\n第一段。\n\n## 第一节\n第二段。';
  const split = splitManuscriptChapters(md, { rule: 'markdown', startOrder: 10 });
  assert.deepEqual(
    split.map((item) => [item.order, item.title, item.content]),
    [
      [10, '序幕', '第一段。'],
      [11, '第一节', '第二段。'],
    ],
  );

  const single = splitManuscriptChapters(md, { rule: 'single', fallbackTitle: '整稿' });
  assert.equal(single.length, 1);
  assert.equal(single[0].title, '整稿');
  assert.equal(single[0].content, md);
});

test('splitManuscriptChapters rejects NUL bytes and flags oversized chapters', () => {
  assert.throws(() => splitManuscriptChapters('第一章\n含\0非法字节'), /NUL/);
  const big = '第一章 超长\n' + '字'.repeat(Math.ceil((MAX_CHAPTER_CONTENT_BYTES + 30) / 3));
  const chapters = splitManuscriptChapters(big);
  assert.equal(chapters.length, 1);
  assert.equal(chapters[0].oversized, true);
});
