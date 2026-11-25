import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  exportAnalysisLibrary,
  exportAppliedCanon,
  exportBookCollection,
  exportChapterAnalysis,
  exportChapterRevision,
  exportManuscript,
  exportResearch,
  exportStoryBible,
} from '../src/workspace-export.ts';

const scope = { projectId: 'project', branchId: 'branch' };
const appliedMedia = '20423da1-217d-4be2-930c-181d42d4eeb0';
const draftMedia = 'd11bafe9-1dd8-4704-b018-4a77256d1445';

test('outcome ZIPs pin approved content and media, and do not download on a failed read', async (t) => {
  const draft = {
    id: 'character',
    version: 4,
    title: 'Current name',
    kind: 'character',
    order: null,
    notes: 'Draft-only text',
    references: { media: [draftMedia, draftMedia] },
  };
  const reads = [];
  const downloads = [];
  let failMedia = false;
  let chapters = false;
  let linkedCanon = true;
  let failAnalysis = false;
  const analysisReads = [];
  t.mock.method(URL, 'createObjectURL', (blob) => {
    downloads.push(blob);
    return 'blob:outcome';
  });
  t.mock.method(URL, 'revokeObjectURL', () => {});
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  t.after(() => {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  });
  globalThis.document = {
    createElement: () => ({ click() {}, remove() {} }),
    body: { append() {} },
  };
  globalThis.window = {
    setTimeout: (callback) => callback(),
    __TAURI__: {
      core: {
        invoke: async (_command, { request }) => {
          assert.equal(request.projectId, scope.projectId);
          assert.equal(request.branchId, scope.branchId);
          switch (request.op) {
            case 'canon.coreRead':
              assert.equal(request.version, null);
              return { version: 3, content: 'Applied branch rules' };
            case 'story.list':
              return request.after
                ? []
                : chapters
                  ? [
                      {
                        ...draft,
                        id: 'chapter',
                        kind: 'chapter',
                        title: 'Draft chapter',
                        order: 1,
                      },
                      {
                        ...draft,
                        id: 'empty',
                        kind: 'chapter',
                        title: 'Empty chapter',
                        order: 2,
                        references: { media: [appliedMedia] },
                      },
                    ]
                  : linkedCanon
                    ? [
                        draft,
                        {
                          ...draft,
                          id: 'formal-chapter',
                          kind: 'chapter',
                          title: 'Unapproved chapter name',
                          references: {},
                        },
                        {
                          ...draft,
                          id: 'draft-chapter',
                          kind: 'chapter',
                          title: 'Draft-only chapter',
                          references: {},
                        },
                      ]
                    : [draft];
            case 'story.manuscriptRead':
              assert.equal(request.version, 4);
              assert.equal(request.revision, null);
              return request.id === 'chapter'
                ? { revision: 6, content: 'Saved draft prose' }
                : { revision: 0, content: '' };
            case 'canon.entityHistory':
              if (request.id === 'draft-chapter') return [];
              if (request.id === 'formal-chapter')
                return [
                  {
                    version: 1,
                    subject: { kind: 'chapter', title: 'Approved chapter name', draft_version: 1 },
                  },
                ];
              return [
                {
                  version: 2,
                  subject: { kind: 'character', title: 'Approved name', draft_version: 3 },
                },
              ];
            case 'canon.entityRead':
              assert.equal(request.version, 2);
              return JSON.stringify({
                kind: 'character',
                title: 'Approved name',
                order: null,
                notes: 'Approved text',
                references: {
                  media: [appliedMedia],
                  related: ['formal-chapter', 'draft-chapter'],
                },
              });
            case 'analysis.list':
              return request.after === null
                ? [{ id: 'analysis-a' }]
                : request.after === 'analysis-a'
                  ? [{ id: 'analysis-b' }]
                  : [];
            case 'analysis.read': {
              analysisReads.push(request.id);
              if (failAnalysis && request.id === 'analysis-b') throw 'NOT_FOUND';
              const trace = { provider: 'provider', model: 'primary' };
              const source = {
                id: 'source',
                version: 5,
                title: 'Historical record',
                source: 'Library',
                pack_id: 'pack',
                pack_version: 3,
              };
              return {
                id: request.id,
                savedAt: '2026-11-22T00:00:00Z',
                report: {
                  role: 'impact',
                  targetId: 'target',
                  targetVersion: 4,
                  summary: 'Impact summary',
                  analysis: `Text for ${request.id}`,
                  trace,
                  source_quote: 'Pinned draft quote',
                  caveats: ['Caveat'],
                  researchSources: [source],
                  storySources: [
                    {
                      id: 'tide-event',
                      version: 2,
                      kind: 'narrative_event',
                      title: 'Tide event',
                      role: 'location',
                      direction: 'incoming',
                    },
                  ],
                  researchCitations: [{ ...source, quote: 'Historical excerpt' }],
                  knowledgePack: { id: 'pack', version: 3, name: 'Historical pack' },
                  evaluation: {
                    status: 'reviewed',
                    trace: { ...trace, model: 'reviewer' },
                    items: [],
                  },
                },
              };
            }
            case 'research.search':
              return request.after
                ? []
                : [
                    {
                      id: 'research',
                      title: 'Archive source',
                      version: 2,
                      status: 'Verified',
                      excerpt: 'Evidence excerpt',
                      confidence: null,
                    },
                  ];
            case 'asset.read':
              assert.equal(request.version, 1);
              reads.push(request.assetId);
              if (failMedia) throw 'NOT_FOUND';
              return { mime: 'image/png', base64: 'iVBORw0KGgo=' };
            default:
              throw Error(`Unexpected operation: ${request.op}`);
          }
        },
      },
    },
  };

  assert.equal(await exportAppliedCanon(scope, 'Novel', false, true), 2);
  const formal = unzipSync(new Uint8Array(await downloads[0].arrayBuffer()));
  assert.deepEqual(reads, [appliedMedia]);
  assert.deepEqual(Object.keys(formal).sort(), [`media/${appliedMedia}.png`, 'outcome.md']);
  assert.deepEqual([...formal[`media/${appliedMedia}.png`]], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.match(strFromU8(formal['outcome.md']), /Approved text/);
  assert.match(strFromU8(formal['outcome.md']), /核心正史\n\n正式版本 3\n\nApplied branch rules/);
  assert.ok(strFromU8(formal['outcome.md']).includes(`(./media/${appliedMedia}.png)`));
  assert.doesNotMatch(strFromU8(formal['outcome.md']), /Draft-only text/);
  assert.match(strFromU8(formal['outcome.md']), /关联（related）：Approved chapter name/);
  assert.doesNotMatch(
    strFromU8(formal['outcome.md']),
    /Unapproved chapter name|Draft-only chapter/,
  );

  linkedCanon = false;
  assert.equal(await exportStoryBible(scope, 'Novel', true), 1);
  const savedDraft = unzipSync(new Uint8Array(await downloads[1].arrayBuffer()));
  assert.deepEqual(reads, [appliedMedia, draftMedia]);
  assert.deepEqual(Object.keys(savedDraft).sort(), [`media/${draftMedia}.png`, 'outcome.md']);
  assert.match(strFromU8(savedDraft['outcome.md']), /Draft-only text/);

  chapters = true;
  assert.equal(await exportManuscript(scope, 'Novel', true), 1);
  const manuscript = unzipSync(new Uint8Array(await downloads[2].arrayBuffer()));
  assert.deepEqual(reads, [appliedMedia, draftMedia, draftMedia]);
  assert.deepEqual(Object.keys(manuscript).sort(), [`media/${draftMedia}.png`, 'outcome.md']);
  const prose = strFromU8(manuscript['outcome.md']);
  assert.match(prose, /Saved draft prose/);
  assert.ok(prose.includes(`(./media/${draftMedia}.png)`));
  assert.doesNotMatch(prose, /Empty chapter/);

  failMedia = true;
  await assert.rejects(exportManuscript(scope, 'Novel', true), (error) => error === 'NOT_FOUND');
  assert.equal(downloads.length, 3);

  assert.equal(await exportAnalysisLibrary(scope, 'Novel', true), 2);
  assert.deepEqual(analysisReads, ['analysis-a', 'analysis-b']);
  const analysis = unzipSync(new Uint8Array(await downloads[3].arrayBuffer()));
  assert.deepEqual(Object.keys(analysis), ['outcome.md']);
  const text = strFromU8(analysis['outcome.md']);
  for (const fragment of [
    'Text for analysis-a',
    'Text for analysis-b',
    'target · 版本 4',
    'Pinned draft quote',
    'Historical excerpt',
    'source · 版本 5',
    'Historical pack · pack · 版本 3',
    'provider / reviewer',
    'Tide event · tide-event · 版本 2 · 引用目标 (location)',
  ]) {
    assert.ok(text.includes(fragment), `missing ${fragment}`);
  }
  failAnalysis = true;
  await assert.rejects(
    exportAnalysisLibrary(scope, 'Novel', true),
    (error) => error === 'NOT_FOUND',
  );
  assert.equal(downloads.length, 4);

  assert.equal(await exportResearch(scope, 'Novel', true), 1);
  const research = unzipSync(new Uint8Array(await downloads[4].arrayBuffer()));
  assert.match(strFromU8(research['outcome.md']), /已查证 · 版本 2[\s\S]*Evidence excerpt/);
  assert.equal(
    exportChapterRevision(scope.branchId, 'chapter', 'Chapter *one*', {
      revision: 2,
      content: 'Historical draft prose',
    }),
    true,
  );
  assert.equal(
    await downloads[5].text(),
    '# Chapter \\*one\\*\n\n正文草稿 · 版本 2\n\nHistorical draft prose\n',
  );
  assert.equal(
    exportChapterRevision(scope.branchId, 'chapter', 'Chapter *one*', {
      revision: 3,
      content: '  ',
    }),
    false,
  );
  assert.equal(downloads.length, 6);
  const source = { source_id: 'source-a', source_version: 5, authority: 'applied_canon' };
  const analysisRun = {
    id: 'analysis-run',
    chapterId: 'chapter',
    chapterVersion: 2,
    state: 'Completed',
    updatedAt: '2026-01-01T00:00:00Z',
    request: { autonomy: 'L1', manuscriptRevision: 3 },
    plan: [{ id: 'continuity' }, { id: 'style' }, { id: 'research' }],
    attempts: [
      {
        node_id: 'continuity',
        state: 'Succeeded',
        output: {
          revision: 3,
          trace: { model: 'reviewer' },
          manifest: { project_id: scope.projectId, branch_id: scope.branchId },
          sources: [source],
          findings: [
            {
              source,
              detail: 'Conflicting dates',
              manuscript_quote: 'First line\n# Second line',
              source_quote: 'Pinned evidence',
            },
          ],
        },
      },
      {
        node_id: 'style',
        state: 'Succeeded',
        output: { revision: 3, observations: [{ detail: 'Style finding', quote: 'First line' }] },
      },
      {
        node_id: 'research',
        state: 'Succeeded',
        output: { revision: 3, evidenceStatus: 'no_sources', evidenceIssues: [] },
      },
    ],
  };
  assert.equal(exportChapterAnalysis(scope, { ...analysisRun, state: 'Paused' }), false);
  assert.equal(exportChapterAnalysis({ ...scope, branchId: 'other' }, analysisRun), false);
  assert.equal(
    exportChapterAnalysis(scope, {
      ...analysisRun,
      request: { ...analysisRun.request, manuscriptRevision: 4 },
    }),
    false,
  );
  assert.equal(exportChapterAnalysis(scope, analysisRun), true);
  const analysisText = await downloads[6].text();
  assert.match(
    analysisText,
    /正文版本 3[\s\S]*Conflicting dates[\s\S]*First line\n> \\# Second line[\s\S]*Pinned evidence[\s\S]*版本 5/,
  );
  assert.match(analysisText, /风格评审[\s\S]*Style finding[\s\S]*研究证据复核[\s\S]*未做证据比对/);
  assert.equal(
    exportChapterAnalysis(scope, { ...analysisRun, attempts: analysisRun.attempts.slice(0, 2) }),
    false,
  );
  assert.equal(downloads.length, 7);

  // Full-book collection export: UTF-8 exact match, TOC, Applied Canon, Verified Research only.
  chapters = true;
  const beforeBookDownloads = downloads.length;
  const count = await exportBookCollection(
    scope,
    '时锁城',
    { source: 'draft', includeToc: true, includeAppliedCanon: true, includeVerifiedResearch: true },
    false,
  );
  assert.ok(count >= 3);
  assert.equal(downloads.length, beforeBookDownloads + 1);
  const bookMd = await downloads.at(-1).text();
  assert.match(bookMd, /# 时锁城 · 整部作品合集/);
  assert.match(bookMd, /## 目录/);
  assert.match(bookMd, /Saved draft prose/);
  assert.match(bookMd, /附录一：已提交正史设定集/);
  assert.match(bookMd, /Applied branch rules/);
  assert.match(bookMd, /附录二：已核验研究资料/);
  assert.match(bookMd, /Archive source/);

  // Negative test: unauthorized / cross-project read rejects and triggers zero downloads.
  const downloadsBeforeFail = downloads.length;
  const originalInvoke = globalThis.window.__TAURI__.core.invoke;
  globalThis.window.__TAURI__.core.invoke = async () => {
    throw 'FORBIDDEN';
  };
  await assert.rejects(
    exportBookCollection(
      { projectId: 'foreign-project', branchId: 'foreign-branch' },
      'Foreign',
      {
        source: 'draft',
        includeToc: true,
        includeAppliedCanon: true,
        includeVerifiedResearch: true,
      },
      false,
    ),
    (err) => err === 'FORBIDDEN',
  );
  assert.equal(downloads.length, downloadsBeforeFail);
  globalThis.window.__TAURI__.core.invoke = originalInvoke;
});
