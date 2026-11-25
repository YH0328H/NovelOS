import { useEffect, useRef, useState } from 'react';
import type { ChapterContext, ChapterSource, ContinuityCategory, ContinuityReview, DesktopOperations } from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

type Target = DesktopOperations['story.continuityStart'][0];

const sourceLabel = {
  project_core: '已应用正史',
  entity_canon: '正史设定',
  prior_canon: '先前章节正史节选',
  related_research: '已查证研究资料',
  branch_memory: '已应用分支记忆',
  style_profile: '风格档案',
  confirmed_blueprint: '已确认蓝图（创作规划）',
  target_chapter: '章节档案',
  chapter_arc: '情节线草稿',
  arc_character: '人物草稿',
  viewpoint_character: '视角人物',
  chapter_event: '时间线事件',
  chapter_fact: '分支事实草稿',
  prior_manuscript: '先前章节正文节选',
};

const categoryLabels: Record<ContinuityCategory, string> = {
  canon_conflict: '疑似正史冲突',
  version_conflict: '与现行正史版本不一致',
  viewpoint_knowledge: '角色认知差异',
  unreliable_narration: '可能是不可靠叙述',
  intentional_suspense: '可能是有意悬念',
  author_decision: '待作者裁决',
};

export function continuityLabel(finding: ContinuityReview['findings'][number]) {
  return categoryLabels[finding.category ?? (finding.source.authority === 'applied_canon' ? 'canon_conflict' : 'author_decision')];
}

export function ContextSources({ manifest, sources, scope, compiled = false }: {
  manifest: ChapterContext['manifest']; sources: ChapterSource[]; compiled?: boolean;
  scope: Pick<Target, 'projectId' | 'branchId'> & { chapterId: string };
}) {
  function describe(source: ChapterSource) {
    return `${sourceLabel[source.reason]} · ${source.source_id} · 版本 ${source.source_version}`
      + (source.unknown_to_viewpoint ? ' · 视角人物未知' : '')
      + (source.reason === 'related_research' && source.pack_version !== undefined ? ` · 知识包版本 ${source.pack_version}` : '');
  }
  return <details>
    <summary>{compiled ? '已编译来源' : '发送给模型的来源'} · {sources.length} 项</summary>
    <p>上下文编译：{manifest.bytes_used} / {manifest.byte_budget} 字节</p>
    {manifest.knowledge_pack && <p>限定知识包：{manifest.knowledge_pack.name} · 版本 {manifest.knowledge_pack.version}</p>}
    {!!sources.length && <ul>{sources.map((source, index) => <li key={`${source.source_id}:${source.source_version}:${index}`}>
      {describe(source)} <ContextOriginal scope={scope} source={source} />
    </li>)}</ul>}
    {!!manifest.omitted.length && <details>
      <summary>编译时因预算排除 {manifest.omitted.length} 项</summary>
      <ul>{manifest.omitted.map((source, index) => <li key={index}>{describe(source)}</li>)}</ul>
    </details>}
    {!!manifest.viewpoint?.withheld_facts && <p>编译时排除角色未知事实 {manifest.viewpoint.withheld_facts} 项</p>}
    {manifest.conflicts?.map((item) => <p key={item.entity_id}>
      版本差异：档案 {item.entity_id} · 草稿 {item.draft_version} / 正式 {item.canon_version} · 草稿未纳入
    </p>)}
  </details>;
}

function ContextOriginal({ scope, source }: {
  scope: Pick<Target, 'projectId' | 'branchId'> & { chapterId: string }; source: ChapterSource;
}) {
  const [original, setOriginal] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function open() {
    if (original !== undefined) { setOriginal(undefined); return; }
    setBusy(true);
    setError('');
    try {
      const { chapterId, ...branch } = scope;
      const ref = { ...branch, id: source.source_id, version: source.source_version };
      switch (source.reason) {
        case 'confirmed_blueprint':
          setOriginal((await workspace('blueprint.readRevision', { ...branch, blueprintId: ref.id, version: ref.version })).confirmed_text ?? '');
          break;
        case 'style_profile': {
          const style = await workspace('style.sourceRead', { ...ref, chapterId });
          const label = { author: '作者风格', project: '作品风格', chapter: '章节风格' }[style.layer];
          setOriginal(`${label} · 版本 ${style.version}\n\n${style.content}`);
          break;
        }
        case 'related_research':
          setOriginal((await workspace('research.read', ref)).excerpt);
          break;
        case 'prior_manuscript':
          setOriginal((await workspace('story.manuscriptRead', {
            ...ref, version: source.chapter_version, revision: source.source_version,
          })).content);
          break;
        case 'entity_canon':
          setOriginal(await workspace('canon.entityRead', { ...ref, id: source.entity_id }));
          break;
        case 'project_core': case 'branch_memory': {
          const entry = await workspace(source.reason === 'project_core' ? 'canon.coreRead' : 'memory.read', {
            ...branch, version: source.source_version,
          });
          if (!entry) throw 'NOT_FOUND';
          setOriginal(entry.content);
          break;
        }
        case 'prior_canon': {
          const result = await workspace('proposal.read', { ...branch, proposalId: source.source_id });
          const change = result.changes.find((item) => item.target === 'canon');
          if (!change || !result.decisions.some((entry) => entry.state === 'Applied')) throw 'NOT_FOUND';
          setOriginal(change.after_text);
          break;
        }
        default: {
          const draft = await workspace('story.read', ref);
          setOriginal(`${draft.title}\n\n${draft.notes}`);
        }
      }
    } catch (cause) { setError(explain(cause)); }
    finally { setBusy(false); }
  }

  return <>
    <button type="button" disabled={busy} onClick={() => void open()}>{original === undefined ? '查看原始版本' : '收起原始版本'}</button>
    {error && <p role="alert">{error}</p>}
    {original !== undefined && <label>原始版本<textarea readOnly rows={5} value={original} /></label>}
  </>;
}

export function ChapterContinuity({ target, canCheck, dirty }: { target: Target; canCheck: boolean; dirty: boolean }) {
  const [review, setReview] = useState<ContinuityReview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function run() {
    if (active.current || !canCheck || dirty) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    setReview(undefined);
    try {
      const { jobId } = await workspace('story.continuityStart', target);
      for (let attempt = 0; attempt < 150 && !controller.signal.aborted; attempt++) {
        const reply = await workspace('story.continuityPoll', { ...target, jobId });
        if (controller.signal.aborted) return;
        if (reply.status === 'ready') {
          setReview(reply.preview);
          return;
        }
        await new Promise<void>((resolve) => window.setTimeout(resolve, 600));
      }
      if (!controller.signal.aborted) throw 'MODEL_UNAVAILABLE';
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause === 'CONFLICT' || cause === 'NOT_FOUND'
          ? '正文或参考资料已变更，或检查已过期。请重新检查。'
          : explain(cause));
      }
    } finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section aria-label="章节连贯性检查">
      <button type="button" disabled={!canCheck || dirty || busy} onClick={() => void run()}>
        检查已保存正文
      </button>
      {busy && <p role="status">正在检查章节连贯性…</p>}
      {error && <p role="alert">{error}</p>}
      {review && (
        <>
          <p role="status">
            正文版本 {review.revision} · {review.trace.model}
            {review.revision !== target.revision ? ' · 旧版本结果' : dirty ? ' · 不含未保存修改' : ''}
          </p>
          {!review.findings.length && <p>模型在本次检查的资料中未发现明显冲突。</p>}
          <ContextSources manifest={review.manifest} sources={review.sources}
            scope={{ projectId: target.projectId, branchId: target.branchId, chapterId: target.id }} />
          <ul>
            {review.findings.map((finding, index) => (
              <li key={index}>
                <strong>{continuityLabel(finding)}</strong>
                <p>{finding.detail}</p>
                <p>正文：<q>{finding.manuscript_quote}</q></p>
                <p>{sourceLabel[finding.source.reason]} · 版本 {finding.source.source_version}：<q>{finding.source_quote}</q></p>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
