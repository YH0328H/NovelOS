import type {
  ResearchRevision,
  AnalysisSummary,
  ChapterAnalysisSummary,
  ManuscriptRevision,
  SavedAnalysis,
  StoryDraftRevision,
  StoryKind,
  WorkflowDetail,
} from '../../../packages/shared-types/desktop-workspace';
import { workspace } from './workspace-api.ts';
import { buildOutcomeArchive, OutcomeArchiveError } from './outcome-archive.ts';
import { analysisMarkdown } from './specialist-markdown.ts';

type Scope = { projectId: string; branchId: string };
const storyLabels: Record<StoryKind, string> = {
  character: '人物',
  character_relationship: '人物关系',
  world_entity: '世界实体',
  story_arc: '故事线',
  chapter: '章节',
  narrative_event: '时间线事件',
  story_fact: '事实',
  foreshadowing: '伏笔',
};

export function fileStem(title: string) {
  return title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 48);
}

export function downloadMarkdown(name: string, parts: string[]) {
  downloadBlob(name, new Blob(parts, { type: 'text/markdown;charset=utf-8' }));
}

function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function heading(title: string) {
  return title.replace(/[^\S ]+/g, ' ').replace(/[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g, '\\$&');
}

export function exportChapterRevision(
  branchId: string,
  chapterId: string,
  title: string,
  revision: ManuscriptRevision,
) {
  if (revision.revision < 1 || !revision.content.trim()) return false;
  const stem = `${fileStem(title)}-${branchId.slice(0, 8)}-${chapterId.slice(0, 8)}-v${revision.revision}`;
  downloadMarkdown(`${stem}.md`, [
    `# ${heading(title)}\n\n正文草稿 · 版本 ${revision.revision}\n\n`,
    revision.content,
    '\n',
  ]);
  return true;
}

function chapterAnalysisMarkdown(
  scope: Scope,
  task: WorkflowDetail,
  title?: string | null,
  level = '#',
) {
  const revision = task.request.manuscriptRevision;
  const review = task.attempts.find(
    (node) => node.node_id === 'continuity' && node.state === 'Succeeded',
  )?.output;
  if (
    task.state !== 'Completed' ||
    task.request.autonomy !== 'L1' ||
    revision === undefined ||
    !review?.findings ||
    review.revision !== revision ||
    !review.manifest ||
    !review.sources ||
    !review.trace ||
    review.manifest.project_id !== scope.projectId ||
    review.manifest.branch_id !== scope.branchId
  )
    return null;
  const sourceLine = (source: (typeof review.sources)[number]) =>
    `${heading(source.source_id)} · 版本 ${source.source_version} · ${heading(source.authority)}`;
  const quote = (text: string) =>
    text
      .split(/\r\n|\n|\r/)
      .map(heading)
      .join('\n> ');
  const output = (step: string) =>
    task.attempts.find((node) => node.node_id === step && node.state === 'Succeeded')?.output;
  const style = output('style');
  const research = output('research');
  if (
    task.plan.some(
      ({ id }) =>
        (id === 'style' && (!style?.observations || style.revision !== revision)) ||
        (id === 'research' && (!research?.evidenceStatus || research.revision !== revision)),
    )
  )
    return null;
  const parts = [
    `${level} ${title ? heading(title) : '章节分析'}\n\n`,
    `任务：${heading(task.id)}\n\n章节：${heading(task.chapterId)} · 档案版本 ${task.chapterVersion} · 正文版本 ${revision}\n\n`,
    `模型：${heading(review.trace.model)}\n\n完成时间：${heading(task.updatedAt)}\n\n`,
    `${level}# 分析发现\n\n`,
    ...(review.findings.length
      ? review.findings.map(
          (finding, index) =>
            `${level}## ${index + 1}. ${heading(finding.detail)}\n\n` +
            `> 正文：${quote(finding.manuscript_quote)}\n>\n> 来源：${quote(finding.source_quote)}\n\n` +
            `${sourceLine(finding.source)}\n\n`,
        )
      : ['本次检查未发现有引文支持的冲突。\n\n']),
    `${level}# 检查范围\n\n`,
    ...review.sources.map((source) => `- ${sourceLine(source)}\n`),
  ];
  if (style?.observations)
    parts.push(
      `\n${level}# 风格评审\n\n`,
      ...(style.observations.length
        ? style.observations.map((item) => `${heading(item.detail)}\n\n> ${quote(item.quote)}\n\n`)
        : ['本次评审未发现明确的风格差异。\n\n']),
    );
  if (research?.evidenceStatus)
    parts.push(
      `\n${level}# 研究证据复核\n\n`,
      ...(research.evidenceStatus === 'no_sources'
        ? ['本次没有纳入已查证资料，未做证据比对。\n\n']
        : research.evidenceIssues?.length
          ? research.evidenceIssues.map(
              (item) =>
                `${heading(item.detail)}\n\n` +
                `> 正文：${quote(item.draft_quote)}\n>\n> 研究资料：${quote(item.evidence_quote)}\n\n${sourceLine(item.source)}\n\n`,
            )
          : ['纳入的资料中未发现有引文支持的差异。\n\n']),
    );
  return parts;
}

export function exportChapterAnalysis(scope: Scope, task: WorkflowDetail, title?: string | null) {
  const parts = chapterAnalysisMarkdown(scope, task, title);
  if (!parts) return false;
  downloadMarkdown(`chapter-analysis-${task.id}-v${task.request.manuscriptRevision}.md`, parts);
  return true;
}

function mediaReferences(ids: readonly string[], paths?: ReadonlyMap<string, string>) {
  if (!ids.length) return '';
  return paths
    ? `关联素材：${ids.map((id) => `[${id}](./${paths.get(id)})`).join('、')}\n\n`
    : `关联素材编号：${ids.join('、')}\n\n`;
}

async function downloadOutcome(
  scope: Scope,
  stem: string,
  archive: boolean,
  media: Iterable<string>,
  render: (paths?: ReadonlyMap<string, string>) => string[],
) {
  if (!archive) {
    downloadMarkdown(`${stem}.md`, render());
    return;
  }
  const blob = await buildOutcomeArchive(
    media,
    // Asset imports are immutable and are referenced by their branch-scoped ID.
    (assetId) => workspace('asset.read', { ...scope, assetId, version: 1 }),
    (paths) => render(paths).join(''),
  );
  downloadBlob(`${stem}.zip`, blob);
}

async function collect<T extends { id: string }>(page: (after: string | null) => Promise<T[]>) {
  let after: string | null = null;
  const items: T[] = [];
  for (;;) {
    const batch: T[] = await page(after);
    if (batch.length === 0) return items;
    items.push(...batch);
    after = batch[batch.length - 1].id;
  }
}

export async function exportManuscript(scope: Scope, title: string, archive = false) {
  const chapters = (
    await collect<StoryDraftRevision>((after) => workspace('story.list', { ...scope, after }))
  ).filter(({ kind }) => kind === 'chapter');
  chapters.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));

  const included: { chapter: StoryDraftRevision; content: string; revision: number }[] = [];
  for (const chapter of chapters) {
    const saved = await workspace('story.manuscriptRead', {
      ...scope,
      id: chapter.id,
      version: chapter.version,
      revision: null,
    });
    if (saved.revision === 0 || !saved.content.trim()) continue;
    included.push({ chapter, content: saved.content, revision: saved.revision });
  }
  if (included.length)
    await downloadOutcome(
      scope,
      `${fileStem(title)}-${scope.branchId.slice(0, 8)}-manuscript`,
      archive,
      included.flatMap(({ chapter }) => chapter.references.media ?? []),
      (paths) => [
        `# ${heading(title)} · 正文草稿\n\n`,
        ...included.flatMap(({ chapter, revision, content }) => [
          `## ${heading(chapter.title)}\n\n正文版本 ${revision} · 档案版本 ${chapter.version}\n\n`,
          content,
          '\n\n',
          mediaReferences(chapter.references.media ?? [], paths),
        ]),
      ],
    );
  return included.length;
}

export async function exportStoryBible(scope: Scope, title: string, archive = false) {
  const items = await collect<StoryDraftRevision>((after) =>
    workspace('story.list', { ...scope, after }),
  );
  if (!items.length) return 0;
  const names = new Map(items.map(({ id, title: name }) => [id, name]));
  await downloadOutcome(
    scope,
    `${fileStem(title)}-${scope.branchId.slice(0, 8)}-story-bible`,
    archive,
    items.flatMap((item) => item.references.media ?? []),
    (paths) => {
      const parts = [`# ${heading(title)} · 故事设定集\n\n> 当前分支草稿，未提交为正史。\n\n`];
      for (const [kind, label] of Object.entries(storyLabels)) {
        const records = items
          .filter((item) => item.kind === kind)
          .sort(
            (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.title.localeCompare(b.title, 'zh-CN'),
          );
        if (!records.length) continue;
        parts.push(`## ${label}\n\n`);
        for (const item of records) {
          parts.push(
            `### ${heading(item.title)}\n\n草稿版本 ${item.version}${item.order === null ? '' : ` · 顺序 ${item.order}`}\n\n`,
          );
          if (item.notes) parts.push(item.notes, '\n\n');
          parts.push(mediaReferences(item.references.media ?? [], paths));
          for (const [relation, ids] of Object.entries(item.references)) {
            if (relation === 'media') continue;
            const targets = ids.flatMap((id) => (names.has(id) ? [heading(names.get(id)!)] : []));
            if (targets.length) parts.push(`关联：${targets.join('、')}\n\n`);
          }
        }
      }
      return parts;
    },
  );
  return items.length;
}

export async function exportAppliedCanon(
  scope: Scope,
  title: string,
  manuscript: boolean,
  archive = false,
) {
  const core = manuscript ? null : await workspace('canon.coreRead', { ...scope, version: null });
  const drafts = await collect<StoryDraftRevision>((after) =>
    workspace('story.list', { ...scope, after }),
  );
  const pinned: {
    label: string;
    name: string;
    order: number;
    content: string;
    version: number;
    id: string;
    references: StoryDraftRevision['references'];
  }[] = [];
  const formalNames = new Map<string, string>();
  for (const draft of drafts) {
    if (manuscript && draft.kind !== 'chapter') continue;
    const [entry] = await workspace('canon.entityHistory', {
      ...scope,
      id: draft.id,
      before: null,
    });
    if (!entry) continue;
    formalNames.set(draft.id, entry.subject.title);
    if (!manuscript && draft.kind === 'chapter') continue;
    const content = await workspace('canon.entityRead', {
      ...scope,
      id: draft.id,
      version: entry.version,
    });
    // Non-chapter Canon stores the entire approved record; chapter Canon stores prose only.
    const source: Pick<StoryDraftRevision, 'order' | 'notes' | 'references'> = manuscript
      ? await workspace('story.read', {
          ...scope,
          id: draft.id,
          version: entry.subject.draft_version,
        })
      : JSON.parse(content);
    pinned.push({
      label: storyLabels[entry.subject.kind],
      name: entry.subject.title,
      order: source.order ?? 0,
      content: manuscript ? content : source.notes,
      version: entry.version,
      id: draft.id,
      references: source.references,
    });
  }
  if (!pinned.length && !core) return 0;
  pinned.sort(
    (a, b) =>
      a.order - b.order || a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id),
  );
  const suffix = manuscript ? 'canon-manuscript' : 'canon-story-bible';
  await downloadOutcome(
    scope,
    `${fileStem(title)}-${scope.branchId.slice(0, 8)}-${suffix}`,
    archive,
    pinned.flatMap((item) => item.references.media ?? []),
    (paths) => {
      const parts = [`# ${heading(title)} · ${manuscript ? '正史正文' : '正式设定集'}\n\n`];
      if (core) parts.push(`## 核心正史\n\n正式版本 ${core.version}\n\n`, core.content, '\n\n');
      for (const item of pinned) {
        parts.push(
          `## ${heading(item.name)}\n\n${item.label} · 正式版本 ${item.version}\n\n`,
          item.content,
          '\n\n',
          mediaReferences(item.references.media ?? [], paths),
        );
        if (!manuscript)
          for (const [relation, ids] of Object.entries(item.references)) {
            if (relation === 'media') continue;
            const targets = ids.flatMap((id) => {
              const name = formalNames.get(id);
              return name === undefined ? [] : [heading(name)];
            });
            if (targets.length)
              parts.push(`关联（${heading(relation)}）：${targets.join('、')}\n\n`);
          }
      }
      return parts;
    },
  );
  return pinned.length + Number(core !== null);
}

export function exportSavedAnalysis(selected: SavedAnalysis) {
  downloadMarkdown(`analysis-${selected.id}.md`, [
    '# 已归档分析\n\n',
    ...analysisMarkdown(selected),
  ]);
}

export async function exportAnalysisLibrary(scope: Scope, title: string, archive = false) {
  const items = await collect<AnalysisSummary>((after) =>
    workspace('analysis.list', { ...scope, after }),
  );
  if (!items.length) return 0;
  const parts = [`# ${heading(title)} · 已归档分析\n\n`];
  for (const { id } of items) {
    parts.push(...analysisMarkdown(await workspace('analysis.read', { ...scope, id })));
  }
  await downloadOutcome(
    scope,
    `${fileStem(title)}-${scope.branchId.slice(0, 8)}-analysis`,
    archive,
    [],
    () => parts,
  );
  return items.length;
}

export async function exportChapterAnalysisLibrary(scope: Scope, title: string, archive = false) {
  const items = await collect<ChapterAnalysisSummary>((after) =>
    workspace('workflow.analysisList', { ...scope, after }),
  );
  if (!items.length) return 0;
  const parts = [`# ${heading(title)} · 章节分析\n\n`];
  for (const item of items) {
    const detail = await workspace('workflow.read', { ...scope, runId: item.id });
    const report = chapterAnalysisMarkdown(scope, detail, item.chapterTitle, '##');
    if (!report) throw new OutcomeArchiveError('章节分析结果不完整，无法导出。');
    parts.push(...report, '\n');
  }
  await downloadOutcome(
    scope,
    `${fileStem(title)}-${scope.branchId.slice(0, 8)}-chapter-analysis`,
    archive,
    [],
    () => parts,
  );
  return items.length;
}

export async function exportResearch(scope: Scope, title: string, archive = false) {
  const items = await collect<ResearchRevision>((after) =>
    workspace('research.search', { ...scope, query: '', after }),
  );
  if (!items.length) return 0;
  const parts = [`# ${heading(title)} · 研究资料\n\n`];
  const labels = {
    Provisional: '待验证',
    Verified: '已查证',
    Contested: '有争议',
    Deprecated: '已废弃',
  };
  for (const item of items) {
    parts.push(`## ${heading(item.title)}\n\n${labels[item.status]} · 版本 ${item.version}\n\n`);
    parts.push(`- 资料编号：${item.id}\n`);
    for (const [label, value] of [
      ['来源', item.source],
      ['作者', item.creator],
      ['地址', item.url],
      ['发布', item.published],
      ['访问', item.accessed],
      ['可信度', item.confidence === null ? '' : `${item.confidence}%`],
      ['查证依据', item.rationale],
    ]) {
      if (value) parts.push(`- ${label}：${heading(value)}\n`);
    }
    for (const origin of item.origins ?? []) {
      parts.push(`- 原始资料：${origin.id} · 版本 ${origin.version}\n`);
    }
    parts.push(
      '\n',
      item.excerpt
        .split(/\r?\n/)
        .map((line) => `> ${line}`)
        .join('\n'),
      '\n\n',
    );
  }
  await downloadOutcome(
    scope,
    `${fileStem(title)}-${scope.branchId.slice(0, 8)}-research`,
    archive,
    [],
    () => parts,
  );
  return items.length;
}

export type BookCollectionOptions = {
  source: 'draft' | 'canon';
  includeToc: boolean;
  includeAppliedCanon: boolean;
  includeVerifiedResearch: boolean;
};

export async function exportBookCollection(
  scope: Scope,
  title: string,
  options: BookCollectionOptions,
  archive = false,
) {
  const allStory = await collect<StoryDraftRevision>((after) =>
    workspace('story.list', { ...scope, after }),
  );
  const chapters: {
    id: string;
    title: string;
    order: number;
    version: number;
    content: string;
    media: string[];
  }[] = [];

  if (options.source === 'draft') {
    const draftChapters = allStory
      .filter((item) => item.kind === 'chapter')
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
    for (const chapter of draftChapters) {
      const saved = await workspace('story.manuscriptRead', {
        ...scope,
        id: chapter.id,
        version: chapter.version,
        revision: null,
      });
      if (saved.revision === 0 || !saved.content.trim()) continue;
      chapters.push({
        id: chapter.id,
        title: chapter.title,
        order: chapter.order ?? 0,
        version: saved.revision,
        content: saved.content,
        media: chapter.references.media ?? [],
      });
    }
  } else {
    const draftChapters = allStory.filter((item) => item.kind === 'chapter');
    for (const chapter of draftChapters) {
      const [entry] = await workspace('canon.entityHistory', {
        ...scope,
        id: chapter.id,
        before: null,
      });
      if (!entry) continue;
      const content = await workspace('canon.entityRead', {
        ...scope,
        id: chapter.id,
        version: entry.version,
      });
      const source = await workspace('story.read', {
        ...scope,
        id: chapter.id,
        version: entry.subject.draft_version,
      });
      chapters.push({
        id: chapter.id,
        title: entry.subject.title,
        order: source.order ?? 0,
        version: entry.version,
        content,
        media: source.references.media ?? [],
      });
    }
    chapters.sort(
      (a, b) =>
        a.order - b.order || a.title.localeCompare(b.title, 'zh-CN') || a.id.localeCompare(b.id),
    );
  }

  let coreCanon: { version: number; content: string } | null = null;
  const canonEntities: {
    label: string;
    name: string;
    version: number;
    content: string;
    media: string[];
  }[] = [];
  if (options.includeAppliedCanon) {
    coreCanon = await workspace('canon.coreRead', { ...scope, version: null });
    for (const item of allStory) {
      if (item.kind === 'chapter') continue;
      const [entry] = await workspace('canon.entityHistory', {
        ...scope,
        id: item.id,
        before: null,
      });
      if (!entry) continue;
      const raw = await workspace('canon.entityRead', {
        ...scope,
        id: item.id,
        version: entry.version,
      });
      const parsed: Pick<StoryDraftRevision, 'notes' | 'references'> = JSON.parse(raw);
      canonEntities.push({
        label: storyLabels[entry.subject.kind],
        name: entry.subject.title,
        version: entry.version,
        content: parsed.notes,
        media: parsed.references.media ?? [],
      });
    }
    canonEntities.sort(
      (a, b) => a.label.localeCompare(b.label, 'zh-CN') || a.name.localeCompare(b.name, 'zh-CN'),
    );
  }

  let verifiedResearch: ResearchRevision[] = [];
  if (options.includeVerifiedResearch) {
    const allResearch = await collect<ResearchRevision>((after) =>
      workspace('research.search', { ...scope, query: '', after }),
    );
    verifiedResearch = allResearch.filter((item) => item.status === 'Verified');
  }

  const totalItems =
    chapters.length + Number(coreCanon !== null) + canonEntities.length + verifiedResearch.length;
  if (!totalItems) return 0;

  const mediaIds = [
    ...chapters.flatMap((item) => item.media),
    ...canonEntities.flatMap((item) => item.media),
  ];

  await downloadOutcome(
    scope,
    `${fileStem(title)}-${scope.branchId.slice(0, 8)}-book-collection`,
    archive,
    mediaIds,
    (paths) => {
      const parts: string[] = [
        `# ${heading(title)} · 整部作品合集\n\n`,
        `> 正文来源：${options.source === 'canon' ? '已提交正史正文' : '已保存章节正文草稿'}（按章节顺序导出，不含创作顾问私有内容）\n\n`,
      ];

      if (options.includeToc) {
        parts.push('## 目录\n\n');
        chapters.forEach((chapter, index) => {
          parts.push(`${index + 1}. ${heading(chapter.title)}\n`);
        });
        if (options.includeAppliedCanon && (coreCanon || canonEntities.length)) {
          parts.push('- 附录一：已提交正史设定集\n');
        }
        if (options.includeVerifiedResearch && verifiedResearch.length) {
          parts.push('- 附录二：已核验研究资料\n');
        }
        parts.push('\n');
      }

      for (const chapter of chapters) {
        parts.push(
          `## ${heading(chapter.title)}\n\n${options.source === 'canon' ? '正史版本' : '正文版本'} ${chapter.version}\n\n`,
          chapter.content,
          '\n\n',
          mediaReferences(chapter.media, paths),
        );
      }

      if (options.includeAppliedCanon && (coreCanon || canonEntities.length)) {
        parts.push('## 附录一：已提交正史设定集\n\n');
        if (coreCanon) {
          parts.push(
            `### 核心正史（正式版本 ${coreCanon.version}）\n\n`,
            coreCanon.content,
            '\n\n',
          );
        }
        for (const entity of canonEntities) {
          parts.push(
            `### ${heading(entity.name)}（${entity.label} · 正式版本 ${entity.version}）\n\n`,
            entity.content,
            '\n\n',
            mediaReferences(entity.media, paths),
          );
        }
      }

      if (options.includeVerifiedResearch && verifiedResearch.length) {
        parts.push('## 附录二：已核验研究资料\n\n');
        for (const note of verifiedResearch) {
          parts.push(`### ${heading(note.title)}（已查证 · 版本 ${note.version}）\n\n`);
          if (note.source) parts.push(`- 来源：${heading(note.source)}\n`);
          if (note.confidence !== null) parts.push(`- 可信度：${note.confidence}%\n`);
          parts.push(
            '\n',
            note.excerpt
              .split(/\r?\n/)
              .map((line) => `> ${line}`)
              .join('\n'),
            '\n\n',
          );
        }
      }

      return parts;
    },
  );
  return totalItems;
}
