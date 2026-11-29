import { FormCard } from './ui/ConfirmPopover';
import { useEffect, useRef, useState } from 'react';
import type {
  CustomAgent,
  KnowledgePackSummary,
  SpecialistResult,
  SpecialistRole,
  StoryDraftRevision,
  StoryKind,
  WorkflowDefinition,
  WritingSkill,
} from '../../../packages/shared-types/desktop-workspace';
import { SpecialistCitations } from './SpecialistCitations';
import { EvaluationDetails } from './SpecialistEvaluation';
import {
  evaluationMarkdown,
  researchCitationMarkdown,
  storySourcesMarkdown,
} from './specialist-markdown';
import { SpecialistStorySources, storyRoute as route } from './SpecialistStorySources';
import { SkillSource } from './SkillSource';
import { explain, workspace } from './workspace-api';
import { downloadMarkdown } from './workspace-export';
import { workflowLabel } from './WorkflowRuns';

export const agents: Record<SpecialistRole, string> = {
  world: '世界架构师',
  character: '人物 Agent',
  story: '剧情架构师',
  impact: '影响分析',
  memory: '记忆更新建议',
};
const kinds: Partial<Record<SpecialistRole, StoryKind[]>> = {
  world: ['world_entity', 'story_fact'],
  character: ['character', 'character_relationship'],
  story: ['story_arc', 'chapter', 'narrative_event', 'foreshadowing'],
};

export function AgentCenter({
  projectId,
  branchId,
  readOnly,
  workflowId,
}: {
  projectId: string;
  branchId: string;
  readOnly: boolean;
  workflowId?: string;
}) {
  const [agentKey, setAgentKey] = useState('world');
  const [definitions, setDefinitions] = useState<CustomAgent[]>([]);
  const [definitionCursor, setDefinitionCursor] = useState<string | null>(null);
  const [definitionsBusy, setDefinitionsBusy] = useState(false);
  const [definitionError, setDefinitionError] = useState('');
  const [skills, setSkills] = useState<WritingSkill[]>([]);
  const [skillCursor, setSkillCursor] = useState<string | null>(null);
  const [skillsBusy, setSkillsBusy] = useState(false);
  const [skillError, setSkillError] = useState('');
  const [skillId, setSkillId] = useState('');
  const [packs, setPacks] = useState<KnowledgePackSummary[]>([]);
  const [packId, setPackId] = useState('');
  const [packCursor, setPackCursor] = useState<string | null>(null);
  const [packsBusy, setPacksBusy] = useState(false);
  const [packError, setPackError] = useState('');
  const [id, setId] = useState('');
  const [brief, setBrief] = useState('');
  const [evaluate, setEvaluate] = useState(false);
  const [localStoryContext, setLocalStoryContext] = useState(false);
  const [durable, setDurable] = useState(false);
  const [plans, setPlans] = useState<WorkflowDefinition[]>([]);
  const [planId, setPlanId] = useState('story.specialist.v1');
  const [planError, setPlanError] = useState('');
  const [queued, setQueued] = useState<{ id: string; waitReason?: string }>();
  const [tokens, setTokens] = useState(16384);
  const [seconds, setSeconds] = useState(180);
  const validBudget =
    Number.isInteger(tokens) &&
    tokens >= 8192 &&
    tokens <= 262144 &&
    Number.isInteger(seconds) &&
    seconds >= 5 &&
    seconds <= 600;
  const [items, setItems] = useState<StoryDraftRevision[]>([]);
  const [after, setAfter] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [result, setResult] = useState<SpecialistResult>();
  const [analysisSource, setAnalysisSource] = useState<{
    kind: 'preview' | 'workflow';
    id: string;
  }>();
  const [analysisSaved, setAnalysisSaved] = useState(false);
  const [edit, setEdit] = useState<{
    content: string;
    base: number;
    original: string;
    commandId: string;
  }>();
  const [saved, setSaved] = useState<{ label: string; href: string }>();
  const active = useRef<AbortController | null>(null);
  const selected = items.find((item) => item.id === id);
  const definition = definitions.find((item) => agentKey === item.id && item.enabled);
  const role = definition?.role ?? (agentKey in agents ? (agentKey as SpecialistRole) : 'world');
  const skill =
    role === 'memory' ? undefined : skills.find((item) => item.id === skillId && item.enabled);
  const pack =
    role === 'memory' ? undefined : packs.find((item) => item.id === packId && item.enabled);
  const plan = plans.find((item) => item.id === planId);

  useEffect(() => {
    if (!durable) return;
    let active = true;
    setPlanError('');
    async function loadPlans() {
      const available: WorkflowDefinition[] = [];
      let after: string | undefined;
      do {
        const batch = await workspace('workflow.catalog', {
          projectId,
          branchId,
          ...(after ? { after } : {}),
        });
        if (!active) return;
        available.push(
          ...batch.filter((entry) => entry.plan.some((step) => step.id === 'specialist_generate')),
        );
        after =
          batch.filter((entry) => entry.packId).length === 20 ? batch.at(-1)?.packId : undefined;
      } while (after);
      setPlans(available);
      setPlanId((current) =>
        available.some((entry) => entry.id === current) ? current : (available[0]?.id ?? ''),
      );
    }
    void loadPlans().catch((cause: unknown) => {
      if (active) setPlanError(explain(cause));
    });
    return () => {
      active = false;
    };
  }, [branchId, durable, projectId]);

  useEffect(() => {
    let live = true;
    const scope = { projectId, branchId };
    void workspace('story.list', { ...scope, after: null })
      .then(async (batch) => {
        if (!live) return;
        setItems(batch);
        setAfter(batch.length === 20 ? batch.at(-1)!.id : null);
        if (!workflowId) return;
        const task = await workspace('workflow.read', { ...scope, runId: workflowId });
        const finalStep = task.plan.at(-1)?.id;
        const output = task.attempts
          .filter((node) => node.node_id === finalStep && node.state === 'Succeeded')
          .at(-1)?.output?.specialist;
        if (!task.specialistRole || task.state !== 'Completed' || !output) throw 'NOT_FOUND';
        const target = await workspace('story.head', { ...scope, id: output.targetId });
        if (!live) return;
        setItems((previous) => [target, ...previous.filter(({ id }) => id !== target.id)]);
        setId(target.id);
        setAgentKey(output.role);
        setResult(output);
        if (output.role === 'impact') setAnalysisSource({ kind: 'workflow', id: task.id });
      })
      .catch((cause: unknown) => {
        if (live) setError(explain(cause));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
      active.current?.abort();
    };
  }, [projectId, branchId, workflowId]);

  async function loadSkills(cursor: string | null) {
    setSkillsBusy(true);
    setSkillError('');
    try {
      const batch = await workspace('skill.list', { projectId, branchId, after: cursor });
      setSkills((previous) =>
        cursor
          ? [...previous, ...batch.filter((item) => !previous.some(({ id }) => id === item.id))]
          : batch,
      );
      setSkillCursor(batch.length === 20 ? batch.at(-1)!.id : null);
      if (!cursor) setSkillId('');
    } catch (cause) {
      setSkillError(explain(cause));
    } finally {
      setSkillsBusy(false);
    }
  }

  async function loadPacks(after: string | null) {
    setPacksBusy(true);
    setPackError('');
    try {
      const batch = await workspace('knowledge.list', { projectId, branchId, after });
      setPacks((previous) => (after ? [...previous, ...batch] : batch));
      setPackCursor(batch.length === 20 ? batch.at(-1)!.id : null);
      if (!after) setPackId('');
    } catch (cause) {
      setPackError(explain(cause));
    } finally {
      setPacksBusy(false);
    }
  }

  useEffect(() => {
    let live = true;
    setDefinitionsBusy(true);
    void workspace('agent.definitionList', { projectId, branchId, after: null })
      .then((batch) => {
        if (live) {
          setDefinitions(batch);
          setDefinitionCursor(batch.length === 20 ? batch.at(-1)!.id : null);
        }
      })
      .catch((cause: unknown) => {
        if (live) setDefinitionError(explain(cause));
      })
      .finally(() => {
        if (live) setDefinitionsBusy(false);
      });
    return () => {
      live = false;
    };
  }, [projectId, branchId]);

  async function loadDefinitions(cursor: string | null) {
    setDefinitionsBusy(true);
    setDefinitionError('');
    try {
      const batch = await workspace('agent.definitionList', { projectId, branchId, after: cursor });
      setDefinitions((previous) =>
        cursor
          ? [...previous, ...batch.filter((item) => !previous.some(({ id }) => id === item.id))]
          : batch,
      );
      setDefinitionCursor(batch.length === 20 ? batch.at(-1)!.id : null);
      if (!cursor && !(agentKey in agents)) {
        setAgentKey('world');
        setId('');
        setResult(undefined);
        setSaved(undefined);
      }
    } catch (cause) {
      setDefinitionError(explain(cause));
    } finally {
      setDefinitionsBusy(false);
    }
  }

  async function more(cursor: string | null) {
    setBusy(true);
    setError('');
    try {
      const batch = await workspace('story.list', { projectId, branchId, after: cursor });
      setItems((previous) => (cursor ? [...previous, ...batch] : batch));
      setAfter(batch.length === 20 ? batch.at(-1)!.id : null);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  async function generate() {
    if (!selected || !brief.trim() || busy || readOnly || packsBusy || (durable && !validBudget))
      return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setResult(undefined);
    setAnalysisSource(undefined);
    setAnalysisSaved(false);
    setSaved(undefined);
    setQueued(undefined);
    setError('');
    try {
      const target = {
        projectId,
        branchId,
        id: selected.id,
        version: selected.version,
        role,
        ...(definition ? { agent: { id: definition.id, version: definition.version } } : {}),
      };
      const guidance = {
        ...(pack ? { knowledgePack: { id: pack.id, version: pack.version } } : {}),
        ...(skill ? { skill: { id: skill.id, version: skill.version } } : {}),
      };
      if (durable) {
        const { role, agent, ...record } = target;
        if (!plan) return;
        const task = await workspace('workflow.start', {
          ...record,
          ...guidance,
          brief,
          tokens,
          seconds,
          commandId: crypto.randomUUID(),
          autonomy: 'L1',
          specialist: {
            role,
            ...(agent ? { agent } : {}),
            ...(role !== 'memory' && localStoryContext ? { localStoryContext: true } : {}),
          },
          definition: plan.id,
        });
        if (!controller.signal.aborted) setQueued(task);
        return;
      }
      const { jobId } = await workspace('agent.previewStart', {
        ...target,
        ...guidance,
        brief,
        ...(evaluate ? { evaluate } : {}),
        ...(role !== 'memory' && localStoryContext ? { localStoryContext: true } : {}),
      });
      for (let i = 0; i < (evaluate ? 285 : 150) && !controller.signal.aborted; i++) {
        const report = await workspace('agent.previewPoll', { ...target, jobId });
        if (controller.signal.aborted) return;
        if (report.status === 'ready') {
          setResult(report.preview);
          if (report.preview.role === 'impact') setAnalysisSource({ kind: 'preview', id: jobId });
          return;
        }
        await new Promise<void>((resolve) => window.setTimeout(resolve, 600));
      }
      if (!controller.signal.aborted) throw 'MODEL_UNAVAILABLE';
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause === 'CONFLICT' ? '档案、能力或知识包版本已变更，请刷新后重试。' : explain(cause),
        );
    } finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function saveAnalysis() {
    if (busy || readOnly || analysisSaved || !analysisSource || result?.role !== 'impact') return;
    setBusy(true);
    setError('');
    try {
      if (analysisSource.kind === 'workflow') {
        await workspace('analysis.saveWorkflow', { projectId, branchId, runId: analysisSource.id });
      } else {
        await workspace('analysis.save', {
          projectId,
          branchId,
          id: result.targetId,
          version: result.targetVersion,
          jobId: analysisSource.id,
          ...(result.definition
            ? { agent: { id: result.definition.id, version: result.definition.version } }
            : {}),
        });
      }
      setAnalysisSaved(true);
    } catch (cause) {
      setError(
        cause === 'NOT_FOUND' && analysisSource.kind === 'preview'
          ? '分析会话已过期，仍可下载当前结果。'
          : explain(cause),
      );
    } finally {
      setBusy(false);
    }
  }

  async function adopt(save: boolean) {
    if (busy || readOnly || !selected || !result || result.role === 'impact') return;
    if (selected.id !== result.targetId || selected.version !== result.targetVersion) return;
    const scope = { projectId, branchId };
    setBusy(true);
    setError('');
    try {
      if (!save) {
        const memory =
          result.role === 'memory'
            ? await workspace('memory.read', { ...scope, version: null })
            : null;
        setEdit({
          content: result.proposal,
          base: result.role === 'memory' ? (memory?.version ?? 0) : selected.version,
          original: result.role === 'memory' ? (memory?.content ?? '') : selected.notes,
          commandId: crypto.randomUUID(),
        });
        return;
      }
      if (!edit || !edit.content.trim() || edit.content === edit.original) return;
      if (result.role === 'memory') {
        const proposal = await workspace('proposal.create', {
          ...scope,
          target: 'memory',
          content: edit.content,
          expected: edit.base,
          commandId: edit.commandId,
        });
        setSaved({ label: '打开待审记忆提案', href: `#/approvals?proposal=${proposal}` });
      } else {
        const { kind, title, order, references } = selected;
        const revision = await workspace('story.save', {
          ...scope,
          id: selected.id,
          expected: edit.base,
          commandId: edit.commandId,
          draft: { kind, title, order, references, notes: edit.content },
        });
        setItems((previous) => previous.map((item) => (item.id === revision.id ? revision : item)));
        setSaved({
          label: `打开草稿版本 ${revision.version}`,
          href: `#/${route[kind]}?id=${revision.id}&version=${revision.version}`,
        });
      }
      setEdit(undefined);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  const eligible = items.filter((item) => !kinds[role] || kinds[role].includes(item.kind));
  const body = result?.role === 'impact' ? result.analysis : result?.proposal;
  return (
    <section aria-label="Agent 中心" aria-busy={busy} data-unsaved-work={edit ? true : undefined}>
      <h2>Agent 中心</h2>
      <form
        className="story-history"
        onSubmit={(event) => {
          event.preventDefault();
          void generate();
        }}
      >
        <FormCard heading="专业任务配置">
          <label>
            专业能力{' '}
            <select
              value={agentKey}
              disabled={!!edit || busy || readOnly}
              onChange={(event) => {
                setAgentKey(event.currentTarget.value);
                setId('');
                setResult(undefined);
                setSaved(undefined);
              }}
            >
              <optgroup disabled={!!edit} label="内置 Agent">
                {Object.entries(agents).map(([key, label]) => (
                  <option disabled={!!edit} key={key} value={key}>
                    {label}
                  </option>
                ))}
              </optgroup>
              {definitions.some((item) => item.enabled) && (
                <optgroup disabled={!!edit} label="自定义 Agent">
                  {definitions
                    .filter((item) => item.enabled)
                    .map((item) => (
                      <option disabled={!!edit} key={item.id} value={item.id}>
                        {item.name} · 版本 {item.version}
                      </option>
                    ))}
                </optgroup>
              )}
            </select>
          </label>
          <div className="work-row">
            <button
              type="button"
              disabled={!!edit || busy || definitionsBusy}
              onClick={() => void loadDefinitions(null)}
            >
              刷新 Agent
            </button>
            {definitionCursor && (
              <button
                type="button"
                disabled={!!edit || busy || definitionsBusy}
                onClick={() => void loadDefinitions(definitionCursor)}
              >
                加载更多 Agent
              </button>
            )}
          </div>
          {definitionError && <p role="alert">{definitionError}</p>}
          <label>
            来源档案{' '}
            <select
              value={id}
              disabled={!!edit || busy || readOnly}
              onChange={(event) => {
                setId(event.currentTarget.value);
                setResult(undefined);
                setSaved(undefined);
              }}
            >
              <option disabled={!!edit} value="">
                选择档案
              </option>
              {eligible.map((item) => (
                <option disabled={!!edit} key={item.id} value={item.id}>
                  {item.title} · 版本 {item.version}
                </option>
              ))}
            </select>
          </label>
          <div className="work-row">
            <button type="button" disabled={!!edit || busy} onClick={() => void more(null)}>
              刷新档案
            </button>
            {after && (
              <button type="button" disabled={!!edit || busy} onClick={() => void more(after)}>
                加载更多
              </button>
            )}
          </div>
          <label>
            任务要求
            <textarea
              required
              maxLength={2048}
              rows={4}
              value={brief}
              disabled={!!edit || busy || readOnly}
              onChange={(event) => setBrief(event.currentTarget.value)}
            />
          </label>
          {role !== 'memory' && !readOnly && (
            <div className="work-row">
              <label>
                创作技能{' '}
                <select
                  value={skill?.id ?? ''}
                  disabled={!!edit || busy || skillsBusy}
                  onChange={(event) => setSkillId(event.currentTarget.value)}
                >
                  <option disabled={!!edit} value="">
                    不使用技能
                  </option>
                  {skills
                    .filter((item) => item.enabled)
                    .map((item) => (
                      <option disabled={!!edit} key={item.id} value={item.id}>
                        {item.name} · 版本 {item.version}
                      </option>
                    ))}
                </select>
              </label>
              <button
                type="button"
                disabled={!!edit || busy || skillsBusy}
                onClick={() => void loadSkills(null)}
              >
                读取技能
              </button>
              {skillCursor && (
                <button
                  type="button"
                  disabled={!!edit || busy || skillsBusy}
                  onClick={() => void loadSkills(skillCursor)}
                >
                  更多技能
                </button>
              )}
              {skillError && <p role="alert">{skillError}</p>}
            </div>
          )}
          {role !== 'memory' && !readOnly && (
            <div className="work-row">
              <label>
                研究范围{' '}
                <select
                  value={pack?.id ?? ''}
                  disabled={!!edit || busy || packsBusy}
                  onChange={(event) => setPackId(event.currentTarget.value)}
                >
                  <option disabled={!!edit} value="">
                    自动检索当前分支
                  </option>
                  {packs
                    .filter((item) => item.enabled)
                    .map((item) => (
                      <option disabled={!!edit} key={item.id} value={item.id}>
                        {item.name} · 版本 {item.version}
                      </option>
                    ))}
                </select>
              </label>
              <button
                type="button"
                disabled={!!edit || busy || packsBusy}
                onClick={() => void loadPacks(null)}
              >
                {packsBusy ? '正在读取知识包…' : packs.length ? '刷新知识包' : '读取知识包'}
              </button>
              {packCursor && (
                <button
                  type="button"
                  disabled={!!edit || busy || packsBusy}
                  onClick={() => void loadPacks(packCursor)}
                >
                  更多知识包
                </button>
              )}
              {packError && <p role="alert">{packError}</p>}
            </div>
          )}
          <label>
            执行方式{' '}
            <select
              disabled={!!edit}
              value={durable ? 'workflow' : 'preview'}
              onChange={(event) => setDurable(event.currentTarget.value === 'workflow')}
            >
              <option disabled={!!edit} value="preview">
                即时查看
              </option>
              <option disabled={!!edit} value="workflow">
                可恢复任务
              </option>
            </select>
          </label>
          {!durable && (
            <label className="work-row">
              <input
                disabled={!!edit}
                type="checkbox"
                checked={evaluate}
                onChange={(event) => setEvaluate(event.currentTarget.checked)}
              />
              独立复核（额外一次模型调用）
            </label>
          )}
          {durable && (
            <div className="work-row">
              <label>
                工作流{' '}
                <select
                  value={planId}
                  disabled={!!edit || !plans.length}
                  onChange={(event) => setPlanId(event.currentTarget.value)}
                >
                  {!plans.length && (
                    <option disabled={!!edit} value={planId}>
                      等待选择工作流
                    </option>
                  )}
                  {plans.map((entry) => (
                    <option disabled={!!edit} key={entry.id} value={entry.id}>
                      {entry.name
                        ? `${entry.name} · 版本 ${entry.version}`
                        : workflowLabel(entry.id)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Token 上限{' '}
                <input
                  disabled={!!edit}
                  type="number"
                  min={8192}
                  max={262144}
                  value={tokens}
                  onChange={(event) => setTokens(Number(event.currentTarget.value))}
                  required
                />
              </label>
              <label>
                时间上限（秒）{' '}
                <input
                  disabled={!!edit}
                  type="number"
                  min={5}
                  max={600}
                  value={seconds}
                  onChange={(event) => setSeconds(Number(event.currentTarget.value))}
                  required
                />
              </label>
            </div>
          )}
          {durable && planError && <p role="alert">{planError}</p>}
          {role !== 'memory' && (
            <label className="work-row">
              <input
                type="checkbox"
                checked={localStoryContext}
                disabled={!!edit || busy || readOnly}
                onChange={(event) => setLocalStoryContext(event.currentTarget.checked)}
              />
              参考关联档案（仅本机 Ollama）
            </label>
          )}
          <button
            disabled={
              !!edit ||
              busy ||
              readOnly ||
              packsBusy ||
              !selected ||
              !brief.trim() ||
              (durable && (!validBudget || !plan || !!planError))
            }
          >
            {durable ? '启动专业任务' : role === 'impact' ? '分析影响' : '生成建议'}
          </button>
        </FormCard>
      </form>
      {busy && <p role="status">正在读取或处理任务…</p>}
      {error && <p role="alert">{error}</p>}
      {queued && (
        <p role="status">
          {queued.waitReason && `${explain(queued.waitReason)} · `}
          <a href={`#/command?workflow=${queued.id}`}>在指挥中心打开任务</a>
        </p>
      )}
      {result && selected && (
        <section className="story-history" aria-label="Agent 建议">
          <h3>
            {result.definition
              ? `${result.definition.name} · 版本 ${result.definition.version}`
              : agents[result.role]}{' '}
            · {result.trace.model}
          </h3>
          <p>
            来源档案版本 {result.targetVersion}
            {selected.version !== result.targetVersion &&
              ` · 当前版本 ${selected.version}，请重新生成建议后采用。`}
          </p>
          <p>{result.summary}</p>
          {result.skill && (
            <SkillSource
              name={result.skill.name}
              query={{ projectId, branchId, id: result.skill.id, version: result.skill.version }}
            />
          )}
          <label>
            {result.role === 'impact' ? '影响分析结果' : '建议文本'}
            <textarea rows={8} readOnly value={body} />
          </label>
          <p>
            档案草稿引文：<q>{result.source_quote}</q>
          </p>
          <SpecialistCitations
            scope={{ projectId, branchId }}
            citations={result.researchCitations}
            sources={result.researchSources}
            pack={result.knowledgePack}
          />
          <SpecialistStorySources sources={result.storySources} />
          {!!result.caveats.length && (
            <ul>
              {result.caveats.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          )}
          <EvaluationDetails evaluation={result.evaluation} />
          <div className="work-row">
            <a
              href={`#/${route[selected.kind]}?id=${result.targetId}&version=${result.targetVersion}`}
            >
              打开来源档案
            </a>
            <button
              type="button"
              onClick={() =>
                downloadMarkdown(
                  `${result.role}-${result.targetId.slice(0, 8)}-v${result.targetVersion}.md`,
                  [
                    `# ${result.definition ? `${result.definition.name} · 版本 ${result.definition.version}` : agents[result.role]}\n\n来源档案：${result.targetId} · 版本 ${result.targetVersion}\n\n`,
                    result.skill
                      ? `创作技能：${result.skill.name} · ${result.skill.id} · 版本 ${result.skill.version}\n\n`
                      : '',
                    result.summary,
                    '\n\n',
                    body ?? '',
                    '\n\n来源引文：\n',
                    result.source_quote
                      .split(/\r?\n/)
                      .map((line) => `> ${line}`)
                      .join('\n'),
                    '\n\n',
                    ...result.caveats.map((item) => `- ${item}\n`),
                    ...researchCitationMarkdown(result.researchCitations, result.knowledgePack),
                    ...storySourcesMarkdown(result.storySources),
                    ...evaluationMarkdown(result.evaluation),
                  ],
                )
              }
            >
              导出 Markdown
            </button>
            {result.role === 'impact' &&
              !readOnly &&
              (analysisSaved ? (
                <a href="#/outcomes">打开已归档分析</a>
              ) : (
                analysisSource && (
                  <button type="button" disabled={busy} onClick={() => void saveAnalysis()}>
                    保存到成果
                  </button>
                )
              ))}
            {!edit && result.role !== 'impact' && (
              <button
                type="button"
                disabled={busy || readOnly || selected.version !== result.targetVersion}
                onClick={() => void adopt(false)}
              >
                {result.role === 'memory' ? '编辑记忆提案' : '编辑档案草稿'}
              </button>
            )}
          </div>
          {edit && (
            <form
              className="story-history"
              onSubmit={(event) => {
                event.preventDefault();
                void adopt(true);
              }}
            >
              <label>
                {result.role === 'memory' ? '当前正式记忆' : '现有档案备注'}
                <textarea readOnly rows={5} value={edit.original} />
              </label>
              <label>
                {result.role === 'memory' ? '待审记忆全文' : '替换后的草稿备注'}
                <textarea
                  required
                  maxLength={8192}
                  rows={10}
                  disabled={busy || readOnly}
                  value={edit.content}
                  onChange={(event) =>
                    setEdit({
                      ...edit,
                      content: event.currentTarget.value,
                      commandId: crypto.randomUUID(),
                    })
                  }
                />
              </label>
              <button
                disabled={
                  busy || readOnly || !edit.content.trim() || edit.content === edit.original
                }
              >
                {result.role === 'memory' ? '建立待审提案草稿' : '保存为新草稿版本'}
              </button>
              <button type="button" disabled={busy} onClick={() => setEdit(undefined)}>
                取消
              </button>
            </form>
          )}
          {saved && (
            <p role="status">
              <a href={saved.href}>{saved.label}</a>
            </p>
          )}
        </section>
      )}
    </section>
  );
}
