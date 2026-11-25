import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type {
  Blueprint,
  BlueprintSummary,
  ChapterContext,
  ChapterWorkflowAutonomy,
  DesktopOperations,
  KnowledgePackSummary,
  ManuscriptRevision,
  WorkflowQuality,
  WorkflowPriority,
  WorkflowDefinition,
  WritingSkill,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';
import { ChapterContinuity, ContextManifestSummary, ContextSources } from './ChapterContinuity';
import { EntityCanon } from './EntityCanon';
import { StyleProfile } from './StyleProfile';
import {
  chapterAutonomyLabels,
  workflowLabel,
  workflowPermissionLabel,
  workflowPermissions,
  workflowStepLabel,
} from './WorkflowRuns';
import { exportChapterRevision } from './workspace-export';
import { countManuscriptStats, diffManuscript, locateQuoteRange } from './writing-workbench';

type Receipt = Extract<DesktopOperations['story.writerPoll'][1], { status: 'ready' }>['preview'] & {
  jobId: string;
  blueprint?: { id: string; version: number };
};
type Target = Omit<DesktopOperations['story.writerStart'][0], 'brief' | 'taskStyle' | 'blueprint'>;
const budgetPresets = {
  quality: { label: '质量优先', tokens: 131072, seconds: 300, quality: 'no_findings' },
  balanced: { label: '均衡', tokens: 65536, seconds: 180, quality: 'review_all' },
  economy: { label: '成本优先', tokens: 32768, seconds: 120, quality: 'review_all' },
} as const satisfies Record<
  string,
  { label: string; tokens: number; seconds: number; quality: WorkflowQuality }
>;
const restrictionLabels = {
  author: '作者',
  project: '作品',
  branch: '分支',
  workflow: '工作流',
} as const;
type DefinitionRules = DesktopOperations['workflow.definitionRestrictionsRead'][1];

type DrawerTab = 'context' | 'continuity' | 'writer' | 'style';

function ManuscriptDiff({
  older,
  current,
}: {
  older: ManuscriptRevision;
  current: ManuscriptRevision;
}) {
  const segments = diffManuscript(older.content, current.content);
  return (
    <div className="work-diff">
      <div>
        <h4>历史版本 {older.revision}</h4>
        <pre>
          {segments.older.prefix}
          {segments.older.changed && <mark>{segments.older.changed}</mark>}
          {segments.older.suffix}
        </pre>
      </div>
      <div>
        <h4>当前已保存版本 {current.revision}</h4>
        <pre>
          {segments.current.prefix}
          {segments.current.changed && <mark>{segments.current.changed}</mark>}
          {segments.current.suffix}
        </pre>
      </div>
    </div>
  );
}

export function ChapterWriter({
  target,
  title,
  readOnly,
  workflowId,
  metaSlot,
}: {
  target: Target;
  title: string;
  readOnly: boolean;
  workflowId?: string;
  metaSlot?: ReactNode;
}) {
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('context');
  const [editorFont, setEditorFont] = useState<'sm' | 'md' | 'lg'>('md');
  const [editorSerif, setEditorSerif] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [compiledContext, setCompiledContext] = useState<ChapterContext>();
  const [contextBusy, setContextBusy] = useState(false);
  const [contextError, setContextError] = useState('');
  const manuscriptRef = useRef<HTMLTextAreaElement>(null);
  const [located, setLocated] = useState<{
    quote: string;
    label: string;
    occurrence: number;
    missing?: boolean;
  }>();
  const [brief, setBrief] = useState('');
  const [taskStyle, setTaskStyle] = useState('');
  const [result, setResult] = useState<Receipt>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const [saved, setSaved] = useState<ManuscriptRevision>();
  const [adopted, setAdopted] = useState<
    { writerJobId: string; blueprint?: Receipt['blueprint'] } | { workflowId: string }
  >();
  const [manuscript, setManuscript] = useState('');
  const [saving, setSaving] = useState(false);
  const [manuscriptError, setManuscriptError] = useState('');
  const [exportStatus, setExportStatus] = useState('');
  const [history, setHistory] = useState<ManuscriptRevision>();
  const [previous, setPrevious] = useState(1);
  const [flow, setFlow] = useState<string>();
  const [flowStatus, setFlowStatus] = useState('');
  const pendingWorkflow = useRef<{ fingerprint: string; commandId: string } | null>(null);
  const [tokens, setTokens] = useState<number>(budgetPresets.balanced.tokens);
  const [seconds, setSeconds] = useState<number>(budgetPresets.balanced.seconds);
  const [quality, setQuality] = useState<WorkflowQuality>(budgetPresets.balanced.quality);
  const [priority, setPriority] = useState<WorkflowPriority>('normal');
  const [autonomy, setAutonomy] = useState<Exclude<ChapterWorkflowAutonomy, 'L1'>>('L2');
  const [analysisDefinition, setAnalysisDefinition] = useState('chapter.saved_analysis.v1');
  const [requireVerifiedEvidence, setRequireVerifiedEvidence] = useState(false);
  const [requireNoStyleFindings, setRequireNoStyleFindings] = useState(false);
  const [cap, setCap] = useState('');
  const [rate, setRate] = useState('');
  const [contextBytes, setContextBytes] = useState(24576);
  const costConfigured = cap !== '' || rate !== '';
  const costValid =
    !costConfigured ||
    (cap !== '' &&
      rate !== '' &&
      [cap, rate].every((value) => /^\d{1,7}(\.\d{1,6})?$/.test(value)));
  const budgetValid =
    costValid &&
    Number.isInteger(tokens) &&
    tokens >= 8192 &&
    tokens <= 262144 &&
    Number.isInteger(seconds) &&
    seconds >= 5 &&
    seconds <= 600 &&
    Number.isInteger(contextBytes) &&
    contextBytes >= 8192 &&
    contextBytes <= 24576;
  const budgetPreset =
    Object.entries(budgetPresets).find(
      ([, preset]) =>
        preset.tokens === tokens && preset.seconds === seconds && preset.quality === quality,
    )?.[0] ?? 'custom';
  const [workflowText, setWorkflowText] = useState('');
  const [skills, setSkills] = useState<WritingSkill[]>([]);
  const [skillCursor, setSkillCursor] = useState<string | null>(null);
  const [skillId, setSkillId] = useState('');
  const [styleSkillId, setStyleSkillId] = useState('');
  const [skillsBusy, setSkillsBusy] = useState(false);
  const [plans, setPlans] = useState<WorkflowDefinition[]>([]);
  const [packs, setPacks] = useState<KnowledgePackSummary[]>([]);
  const [packId, setPackId] = useState('');
  const [packCursor, setPackCursor] = useState<string | null>(null);
  const [packsBusy, setPacksBusy] = useState(false);
  const [blueprints, setBlueprints] = useState<BlueprintSummary[]>([]);
  const [blueprint, setBlueprint] = useState<Blueprint>();
  const [blueprintsBusy, setBlueprintsBusy] = useState(false);
  const [planChoice, setPlanChoice] = useState('');
  const [deniedCapabilities, setDeniedCapabilities] = useState<string[]>([]);
  const [definitionPolicy, setDefinitionPolicy] = useState<{
    definition: string;
    rules: DefinitionRules;
    draft: string[];
  }>();
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyError, setPolicyError] = useState('');
  const [policyRefresh, setPolicyRefresh] = useState(0);
  const autoPlan = autonomy !== 'L2';
  const draftingPlans = plans.filter((plan) => plan.plan.some((step) => step.id === 'write'));
  const analysisPlans = plans.filter(
    (plan) =>
      plan.plan.some((step) => step.id === 'continuity') &&
      !plan.plan.some((step) => step.id === 'write'),
  );
  const selectedAnalysis = analysisPlans.find((plan) => plan.id === analysisDefinition);
  const selectedPlan = draftingPlans.find((plan) =>
    autoPlan
      ? !plan.packId &&
        plan.plan.some((step) => step.id === 'style') ===
          (requireNoStyleFindings || !!taskStyle.trim() || !!styleSkillId) &&
        plan.plan.some((step) => step.id === 'research') === (requireVerifiedEvidence || !!packId)
      : plan.id === planChoice,
  );
  const definition = selectedPlan?.id ?? '';
  const modelSteps = workflowPermissions(selectedPlan?.plan ?? []);
  const taskDenials = deniedCapabilities.filter((capability) =>
    modelSteps.some((step) => step.capability === capability),
  );
  const policy = definitionPolicy?.definition === definition ? definitionPolicy : undefined;
  const policyDirty = !!policy && policy.draft.join() !== policy.rules.workflow.denied.join();
  const inheritedRestrictions = policy
    ? Object.fromEntries(
        modelSteps.flatMap((step) => {
          const levels = (Object.keys(restrictionLabels) as (keyof DefinitionRules)[]).filter(
            (level) => policy.rules[level].denied.includes(step.capability),
          );
          return levels.length ? [[step.capability, levels] as const] : [];
        }),
      )
    : selectedPlan?.restrictedCapabilities;
  const inheritedCount = Object.keys(inheritedRestrictions ?? {}).length;
  const hasResearchReview = selectedPlan?.plan.some((step) => step.id === 'research');
  const evidenceMismatch = requireVerifiedEvidence && !hasResearchReview;
  const hasStyleReview = selectedPlan?.plan.some((step) => step.id === 'style');
  const styleMismatch = (requireNoStyleFindings || !!styleSkillId) && !hasStyleReview;
  const selectedSkill = skills.find((item) => item.id === skillId && item.enabled);
  const selectedStyleSkill = skills.find((item) => item.id === styleSkillId && item.enabled);
  const selectedPack = packs.find((item) => item.id === packId && item.enabled);
  const { projectId, branchId, id, version } = target;

  useEffect(() => {
    if (!definition || readOnly) return;
    let open = true;
    void workspace('workflow.definitionRestrictionsRead', { projectId, branchId, definition })
      .then((rules) => {
        if (open) setDefinitionPolicy({ definition, rules, draft: rules.workflow.denied });
      })
      .catch((cause: unknown) => {
        if (open) setPolicyError(explain(cause));
      });
    return () => {
      open = false;
    };
  }, [projectId, branchId, definition, policyRefresh, readOnly]);

  async function saveDefinitionPolicy() {
    if (!policy || !policyDirty || policyBusy || readOnly) return;
    setPolicyBusy(true);
    setPolicyError('');
    try {
      const rules = await workspace('workflow.definitionRestrictionsSave', {
        projectId,
        branchId,
        definition,
        expected: policy.rules.workflow.version,
        denied: policy.draft,
      });
      setDefinitionPolicy({ definition, rules, draft: rules.workflow.denied });
    } catch (cause) {
      setPolicyError(explain(cause));
    } finally {
      setPolicyBusy(false);
    }
  }

  useEffect(() => {
    if (readOnly) return;
    let active = true;
    async function load() {
      let after: string | undefined;
      do {
        const values = await workspace('workflow.catalog', {
          projectId,
          branchId,
          ...(after ? { after } : {}),
        });
        if (!active) return;
        if (!after) {
          setPlans(values);
          setPlanChoice(
            values.find((plan) => plan.plan.some((step) => step.id === 'write'))?.id ?? '',
          );
          setAnalysisDefinition('chapter.saved_analysis.v1');
        } else setPlans((current) => [...current, ...values]);
        after =
          values.filter((item) => item.packId).length === 20 ? values.at(-1)?.packId : undefined;
      } while (after);
    }
    void load().catch((cause: unknown) => {
      if (active) setError(explain(cause));
    });
    return () => {
      active = false;
    };
  }, [projectId, branchId, readOnly]);

  useEffect(() => {
    if (readOnly) return;
    let open = true;
    void workspace('skill.list', { projectId, branchId, after: null })
      .then((batch) => {
        if (!open) return;
        setSkills(batch);
        setSkillId('');
        setSkillCursor(batch.length === 20 ? batch.at(-1)!.id : null);
      })
      .catch((cause: unknown) => {
        if (open) setError(explain(cause));
      });
    return () => {
      open = false;
    };
  }, [projectId, branchId, readOnly]);

  async function loadSkills(after: string | null) {
    setSkillsBusy(true);
    try {
      const batch = await workspace('skill.list', { projectId, branchId, after });
      setSkills((previous) => (after ? [...previous, ...batch] : batch));
      if (!after) setSkillId('');
      setSkillCursor(batch.length === 20 ? batch.at(-1)!.id : null);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setSkillsBusy(false);
    }
  }

  useEffect(() => {
    let mounted = true;
    setAdopted(undefined);
    void workspace('story.manuscriptRead', { projectId, branchId, id, version, revision: null })
      .then((value) => {
        if (!mounted) return;
        setSaved(value);
        setManuscript(value.content);
        setPrevious(Math.max(1, value.revision - 1));
      })
      .catch((cause: unknown) => {
        if (mounted) setManuscriptError(explain(cause));
      });
    return () => {
      mounted = false;
    };
  }, [projectId, branchId, id, version]);

  useEffect(() => () => active.current?.abort(), []);

  useEffect(() => {
    setWorkflowText('');
    if (!workflowId) return;
    let open = true;
    void workspace('workflow.read', { projectId, branchId, runId: workflowId })
      .then((item) => {
        if (
          open &&
          item.chapterId === id &&
          item.chapterVersion === version &&
          item.state === 'Completed'
        ) {
          setWorkflowText(
            item.attempts.find((step) => step.node_id === 'write' && step.state === 'Succeeded')
              ?.output?.text ?? '',
          );
        }
      })
      .catch((cause: unknown) => {
        if (open) setError(explain(cause));
      });
    return () => {
      open = false;
    };
  }, [projectId, branchId, id, version, workflowId]);

  async function loadPacks(after: string | null) {
    setPacksBusy(true);
    setError('');
    try {
      const batch = await workspace('knowledge.list', { projectId, branchId, after });
      setPacks((previous) => (after ? [...previous, ...batch] : batch));
      setPackCursor(batch.length === 20 ? batch.at(-1)!.id : null);
      if (!after) setPackId('');
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setPacksBusy(false);
    }
  }

  async function startWorkflow() {
    if (
      busy ||
      policyBusy ||
      policyDirty ||
      packsBusy ||
      blueprintsBusy ||
      !brief.trim() ||
      !budgetValid ||
      !selectedPlan ||
      evidenceMismatch ||
      styleMismatch ||
      (skillId && !selectedSkill) ||
      (styleSkillId && !selectedStyleSkill) ||
      (packId && !selectedPack)
    )
      return;
    setBusy(true);
    setError('');
    setFlowStatus('');
    try {
      const request = {
        ...target,
        brief,
        tokens,
        seconds,
        quality,
        definition,
        priority,
        contextBytes,
        autonomy,
        ...(taskDenials.length ? { initialDeniedCapabilities: taskDenials } : {}),
        ...(requireVerifiedEvidence ? { requireVerifiedEvidence: true } : {}),
        ...(requireNoStyleFindings ? { requireNoStyleFindings: true } : {}),
        ...(taskStyle.trim() ? { taskStyle: taskStyle.trim() } : {}),
        ...(costConfigured
          ? {
              costCapMicros: Math.round(Number(cap) * 1_000_000),
              rateMicros: Math.round(Number(rate) * 1_000_000),
            }
          : {}),
        ...(selectedSkill
          ? { skill: { id: selectedSkill.id, version: selectedSkill.version } }
          : {}),
        styleSkill: selectedStyleSkill
          ? { id: selectedStyleSkill.id, version: selectedStyleSkill.version }
          : null,
        ...(selectedPack
          ? { knowledgePack: { id: selectedPack.id, version: selectedPack.version } }
          : {}),
        ...(blueprint ? { blueprint: { id: blueprint.id, version: blueprint.version } } : {}),
      };
      await submitWorkflow(request);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  async function submitWorkflow(
    request: Omit<DesktopOperations['workflow.start'][0], 'commandId'>,
  ) {
    const fingerprint = JSON.stringify(request);
    if (pendingWorkflow.current?.fingerprint !== fingerprint)
      pendingWorkflow.current = { fingerprint, commandId: crypto.randomUUID() };
    const receipt = await workspace('workflow.start', {
      ...request,
      commandId: pendingWorkflow.current.commandId,
    });
    pendingWorkflow.current = null;
    setFlow(receipt.id);
    setFlowStatus(
      receipt.waitReason
        ? explain(receipt.waitReason)
        : receipt.state === 'Queued'
          ? '等待可用模型'
          : '后台任务已启动',
    );
  }

  async function analyzeSaved() {
    if (
      readOnly ||
      busy ||
      saving ||
      packsBusy ||
      !selectedAnalysis ||
      !budgetValid ||
      !saved?.revision ||
      !saved.content.trim() ||
      manuscript !== saved.content
    )
      return;
    const styleReview = selectedAnalysis.plan.some((step) => step.id === 'style');
    const researchReview = selectedAnalysis.plan.some((step) => step.id === 'research');
    setBusy(true);
    setError('');
    try {
      await submitWorkflow({
        ...target,
        brief: `检查已保存正文：${selectedAnalysis.name ?? workflowLabel(analysisDefinition)}`,
        autonomy: 'L1',
        definition: analysisDefinition,
        manuscriptRevision: saved.revision,
        tokens,
        seconds,
        priority,
        contextBytes,
        ...(styleReview && taskStyle.trim() ? { taskStyle: taskStyle.trim() } : {}),
        ...(styleReview && selectedStyleSkill
          ? { styleSkill: { id: selectedStyleSkill.id, version: selectedStyleSkill.version } }
          : {}),
        ...(researchReview && selectedPack
          ? { knowledgePack: { id: selectedPack.id, version: selectedPack.version } }
          : {}),
        ...(costConfigured
          ? {
              costCapMicros: Math.round(Number(cap) * 1_000_000),
              rateMicros: Math.round(Number(rate) * 1_000_000),
            }
          : {}),
      });
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!saved || saving || readOnly || saved.content === manuscript) return;
    setSaving(true);
    setManuscriptError('');
    try {
      const value = await workspace('story.manuscriptSave', {
        ...target,
        expected: saved.revision,
        content: manuscript,
        ...adopted,
      });
      setSaved(value);
      setAdopted(undefined);
      setPrevious(Math.max(1, value.revision - 1));
      setHistory(undefined);
    } catch (cause) {
      setManuscriptError(
        adopted && cause === 'NOT_FOUND'
          ? '建议已过期或来源已变更。请重新生成并采用建议；当前正文未丢失。'
          : explain(cause),
      );
    } finally {
      setSaving(false);
    }
  }

  async function loadHistory() {
    setManuscriptError('');
    try {
      setHistory(await workspace('story.manuscriptRead', { ...target, revision: previous }));
    } catch (cause) {
      setManuscriptError(explain(cause));
    }
  }

  function downloadRevision(revision: ManuscriptRevision) {
    setManuscriptError('');
    setExportStatus('');
    try {
      if (exportChapterRevision(branchId, id, title, revision)) {
        setExportStatus(`已发起正文版本 ${revision.revision} 的下载。`);
      }
    } catch (cause) {
      setManuscriptError(explain(cause));
    }
  }

  async function generate() {
    if (active.current || blueprintsBusy || !brief.trim()) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      const source = blueprint
        ? { blueprint: { id: blueprint.id, version: blueprint.version } }
        : {};
      const { jobId } = await workspace('story.writerStart', {
        ...target,
        ...source,
        brief,
        taskStyle: taskStyle.trim(),
      });
      for (let attempt = 0; attempt < 150 && !controller.signal.aborted; attempt++) {
        const reply = await workspace('story.writerPoll', { ...target, ...source, jobId });
        if (controller.signal.aborted) return;
        if (reply.status === 'ready') {
          setResult({ ...reply.preview, ...source, jobId });
          return;
        }
        await new Promise<void>((resolve) => window.setTimeout(resolve, 600));
      }
      if (!controller.signal.aborted) throw 'MODEL_UNAVAILABLE';
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(
          cause === 'NOT_FOUND' || cause === 'CONFLICT'
            ? '章节或来源已变更，或预览已过期。请刷新档案后重新生成。'
            : explain(cause),
        );
      }
    } finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const loadContext = useCallback(
    async (budget = contextBytes) => {
      setContextBusy(true);
      setContextError('');
      try {
        setCompiledContext(
          await workspace('story.chapterContext', {
            projectId,
            branchId,
            id,
            version,
            byteBudget: budget,
          }),
        );
      } catch (cause) {
        setContextError(explain(cause));
      } finally {
        setContextBusy(false);
      }
    },
    [projectId, branchId, id, version, contextBytes],
  );

  useEffect(() => {
    let mounted = true;
    setContextBusy(true);
    setContextError('');
    void workspace('story.chapterContext', { projectId, branchId, id, version, byteBudget: 24576 })
      .then((value) => {
        if (mounted) setCompiledContext(value);
      })
      .catch((cause: unknown) => {
        if (mounted) setContextError(explain(cause));
      })
      .finally(() => {
        if (mounted) setContextBusy(false);
      });
    return () => {
      mounted = false;
    };
  }, [projectId, branchId, id, version]);

  function locateQuote(quote: string, label: string, nextOccurrence?: number) {
    const occurrence = nextOccurrence ?? (located?.quote === quote ? located.occurrence + 1 : 0);
    const match = locateQuoteRange(manuscript, quote, occurrence);
    if (!match) {
      setLocated({ quote, label, occurrence: 0, missing: true });
      return;
    }
    setLocated({ quote, label, occurrence: match.matchIndex, missing: false });
    const textarea = manuscriptRef.current;
    if (textarea) {
      textarea.focus();
      textarea.setSelectionRange(match.start, match.end);
      const beforeLines = manuscript.slice(0, match.start).split(/\r?\n/).length;
      const totalLines = Math.max(1, manuscript.split(/\r?\n/).length);
      textarea.scrollTop = Math.max(0, ((beforeLines - 2) / totalLines) * textarea.scrollHeight);
    }
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void save();
    }
  }

  const stats = countManuscriptStats(manuscript);
  const isDirty = saved !== undefined && saved.content !== manuscript;
  const locatedRange =
    located && !located.missing
      ? locateQuoteRange(manuscript, located.quote, located.occurrence)
      : null;
  const canonComponents =
    compiledContext?.components.filter((item) => item.authority === 'applied_canon') ?? [];
  const researchComponents =
    compiledContext?.components.filter((item) => item.authority === 'verified_research') ?? [];

  return (
    <div
      className={`workbench-main${focusMode ? ' is-focus-mode' : ''}`}
      data-unsaved-work={isDirty || undefined}
      onKeyDown={handleEditorKeyDown}
    >
      <section className="workbench-center" aria-label="章节正文编辑区">
        <header className="workbench-editor-header">
          <div className="work-row">
            <h3>{title}</h3>
            <span className={isDirty ? 'workbench-pill warn' : 'workbench-pill ok'}>
              {isDirty
                ? '有未保存修改'
                : saved?.revision
                  ? `已保存 · 正文版本 ${saved.revision}`
                  : '尚未保存'}
            </span>
            <span className="workbench-pill">
              {stats.nonSpaceChars} 字 · {stats.paragraphs} 段
            </span>
          </div>
          <div className="work-row">
            <div className="spatial-segmented" role="group" aria-label="正文字号">
              <button
                type="button"
                aria-pressed={editorFont === 'sm'}
                onClick={() => setEditorFont('sm')}
              >
                小字
              </button>
              <button
                type="button"
                aria-pressed={editorFont === 'md'}
                onClick={() => setEditorFont('md')}
              >
                标准
              </button>
              <button
                type="button"
                aria-pressed={editorFont === 'lg'}
                onClick={() => setEditorFont('lg')}
              >
                大字
              </button>
            </div>
            <button
              type="button"
              aria-pressed={editorSerif}
              onClick={() => setEditorSerif((v) => !v)}
              title="切换无衬线 / 书卷衬线阅读字体"
            >
              {editorSerif ? '衬线' : '无衬线'}
            </button>
            <button
              type="button"
              aria-pressed={focusMode}
              onClick={() => setFocusMode((v) => !v)}
              title="专注模式：隐藏右侧抽屉、居中沉浸写作"
            >
              {focusMode ? '退出专注' : '专注模式'}
            </button>
            {!readOnly && saved && (
              <button type="button" disabled={saving || !isDirty} onClick={() => void save()}>
                {saving ? '正在保存…' : '保存正文 (Ctrl+S)'}
              </button>
            )}
            {saved && saved.revision > 0 && (
              <button
                type="button"
                disabled={!saved.content.trim()}
                onClick={() => downloadRevision(saved)}
              >
                导出已保存正文
              </button>
            )}
          </div>
        </header>

        {metaSlot}

        {manuscriptError && <p role="alert">{manuscriptError}</p>}
        {exportStatus && <p role="status">{exportStatus}</p>}
        {!readOnly && adopted && (
          <div className="work-row">
            <span className="workbench-pill">
              已关联{'workflowId' in adopted ? '工作流建议' : '模型建议'}
            </span>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setAdopted(undefined);
                setManuscriptError('');
              }}
            >
              解除建议关联
            </button>
          </div>
        )}

        {located && (
          <div className="workbench-locate-banner" role="status">
            <div className="work-row">
              <strong>{located.label}</strong>
              {locatedRange ? (
                <span>
                  已定位原文（第 {locatedRange.matchIndex + 1} / {locatedRange.occurrences} 处）
                </span>
              ) : (
                <span>当前正文中未找到该原句（可能已修改）</span>
              )}
              {locatedRange && locatedRange.occurrences > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    locateQuote(located.quote, located.label, locatedRange.matchIndex + 1)
                  }
                >
                  下一处
                </button>
              )}
              <button type="button" onClick={() => setLocated(undefined)}>
                清除定位
              </button>
            </div>
            <p className="continuity-quote">
              <mark>{located.quote}</mark>
            </p>
          </div>
        )}

        {saved ? (
          <>
            <label className="workbench-editor-field">
              <span className="sr-only">章节正文草稿</span>
              <textarea
                ref={manuscriptRef}
                className={`workbench-manuscript${editorFont !== 'md' ? ` font-${editorFont}` : ''}${editorSerif ? ' font-serif' : ''}`}
                name="chapter-manuscript"
                rows={18}
                placeholder="在此撰写本章正文……支持 Ctrl+S 保存新版本。"
                value={manuscript}
                readOnly={readOnly || saving}
                onChange={(event) => setManuscript(event.currentTarget.value)}
              />
            </label>
            <div className="work-row workbench-editor-footer">
              {saved.provenance && <small>最近生成来源：{saved.provenance.trace.model}</small>}
              {saved.provenance?.taskStyle && (
                <details>
                  <summary>生成时的任务风格</summary>
                  <p>{saved.provenance.taskStyle}</p>
                </details>
              )}
            </div>
            {saved.provenance && (
              <ContextSources
                key={`saved:${id}:${saved.revision}`}
                manifest={saved.provenance.manifest}
                sources={saved.provenance.sources}
                scope={{ projectId, branchId, chapterId: id }}
              />
            )}
            {saved.revision > 1 && (
              <details className="story-history">
                <summary>历史版本对比与恢复（共 {saved.revision} 个版本）</summary>
                <div className="work-row">
                  <label>
                    正文历史版本{' '}
                    <input
                      type="number"
                      min={1}
                      max={saved.revision - 1}
                      value={previous}
                      onChange={(event) => setPrevious(event.currentTarget.valueAsNumber)}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={
                      !Number.isInteger(previous) || previous < 1 || previous >= saved.revision
                    }
                    onClick={() => void loadHistory()}
                  >
                    载入历史对比
                  </button>
                </div>
                {history && (
                  <div className="story-history">
                    <ManuscriptDiff older={history} current={saved} />
                    <div className="work-row">
                      <button
                        type="button"
                        disabled={!history.content.trim()}
                        onClick={() => downloadRevision(history)}
                      >
                        导出此历史版本
                      </button>
                      {!readOnly && (
                        <button
                          type="button"
                          disabled={saving || manuscript === history.content}
                          onClick={() => {
                            if (
                              manuscript !== saved.content &&
                              !window.confirm('用所选历史版本替换尚未保存的正文？')
                            )
                              return;
                            setManuscript(history.content);
                            setAdopted(undefined);
                          }}
                        >
                          将版本 {history.revision} 载入编辑器
                        </button>
                      )}
                    </div>
                    {history.provenance && (
                      <ContextSources
                        key={`history:${id}:${history.revision}`}
                        manifest={history.provenance.manifest}
                        sources={history.provenance.sources}
                        scope={{ projectId, branchId, chapterId: id }}
                      />
                    )}
                  </div>
                )}
              </details>
            )}
          </>
        ) : (
          <p role="status">正在读取章节正文…</p>
        )}
      </section>

      <aside className="workbench-right" aria-label="章节上下文与辅助抽屉">
        <div className="workbench-tabs" role="tablist" aria-label="写作辅助面板">
          {(
            [
              ['context', '上下文与设定'],
              ['continuity', '连贯性审阅'],
              ['writer', 'AI 写作'],
              ['style', '风格档案'],
            ] as const
          ).map(([tabKey, tabLabel]) => (
            <button
              key={tabKey}
              type="button"
              role="tab"
              aria-selected={drawerTab === tabKey}
              className={drawerTab === tabKey ? 'workbench-tab active' : 'workbench-tab'}
              onClick={() => setDrawerTab(tabKey)}
            >
              {tabLabel}
            </button>
          ))}
        </div>

        <div className="workbench-drawer-body" role="tabpanel">
          {drawerTab === 'context' && (
            <div className="story-history">
              <div className="work-row">
                <h4>CIE 上下文快照</h4>
                <button type="button" disabled={contextBusy} onClick={() => void loadContext()}>
                  {contextBusy ? '正在编译…' : '刷新上下文'}
                </button>
              </div>
              {contextError && <p role="alert">{contextError}</p>}
              {compiledContext && (
                <>
                  <ContextManifestSummary
                    manifest={compiledContext.manifest}
                    sources={compiledContext.components}
                  />
                  <details open={canonComponents.length > 0}>
                    <summary>关联正史 Canon 设定（{canonComponents.length}）</summary>
                    {!canonComponents.length ? (
                      <p>当前章节暂未命中已提交正史设定。</p>
                    ) : (
                      <ul className="workbench-context-list">
                        {canonComponents.map((item, index) => (
                          <li key={`${item.source_id}:${index}`}>
                            <strong>
                              {'title' in item.content ? item.content.title : '核心正史'}
                            </strong>
                            <small> · v{item.source_version}</small>
                            <p className="story-notes">
                              {'text' in item.content
                                ? item.content.text
                                : 'excerpt' in item.content
                                  ? item.content.excerpt
                                  : ''}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </details>
                  <details open={researchComponents.length > 0}>
                    <summary>已核验研究笔记（{researchComponents.length}）</summary>
                    {!researchComponents.length ? (
                      <p>当前章节暂未命中已核验研究笔记。</p>
                    ) : (
                      <ul className="workbench-context-list">
                        {researchComponents.map((item, index) => (
                          <li key={`${item.source_id}:${index}`}>
                            <strong>
                              {'title' in item.content
                                ? item.content.title
                                : item.source_id.slice(0, 8)}
                            </strong>
                            <small> · v{item.source_version}</small>
                            <p className="story-notes">
                              {'excerpt' in item.content ? item.content.excerpt : ''}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </details>
                  <ContextSources
                    compiled
                    manifest={compiledContext.manifest}
                    sources={compiledContext.components}
                    scope={{ projectId, branchId, chapterId: id }}
                  />
                </>
              )}
              {saved && (
                <EntityCanon source={{ ...target, revision: saved.revision }} readOnly={readOnly} />
              )}
            </div>
          )}

          {drawerTab === 'continuity' && saved && (
            <div className="story-history">
              {!readOnly ? (
                <>
                  <ChapterContinuity
                    target={{ ...target, revision: saved.revision }}
                    canCheck={Boolean(saved.content.trim()) && !saving}
                    dirty={isDirty}
                    onLocateQuote={(quote, label) => locateQuote(quote, label)}
                    activeQuote={located?.quote}
                  />
                  <details className="story-history">
                    <summary>L1 辅助分析工作流</summary>
                    <label>
                      辅助分析范围{' '}
                      <select
                        value={analysisDefinition}
                        disabled={busy}
                        onChange={(event) => setAnalysisDefinition(event.currentTarget.value)}
                      >
                        {analysisPlans.map((plan) => (
                          <option key={plan.id} value={plan.id}>
                            {plan.name
                              ? `${plan.name} · 版本 ${plan.version}`
                              : workflowLabel(plan.id)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      disabled={
                        busy ||
                        saving ||
                        packsBusy ||
                        !selectedAnalysis ||
                        !budgetValid ||
                        !saved.revision ||
                        !saved.content.trim() ||
                        isDirty
                      }
                      onClick={() => void analyzeSaved()}
                    >
                      运行 L1 辅助分析
                    </button>
                  </details>
                </>
              ) : (
                <p>已归档作品为只读状态，无法发起新的连贯性审阅。</p>
              )}
            </div>
          )}

          {drawerTab === 'writer' && (
            <div className="story-history">
              {!readOnly ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void generate();
                  }}
                >
                  <fieldset disabled={busy}>
                    <label>
                      写作要求
                      <textarea
                        name="writer-brief"
                        value={brief}
                        maxLength={2048}
                        rows={3}
                        required
                        onChange={(event) => setBrief(event.currentTarget.value)}
                      />
                    </label>
                    <label>
                      本次任务风格{' '}
                      <textarea
                        rows={2}
                        maxLength={1500}
                        value={taskStyle}
                        disabled={autoPlan && (policyDirty || policyBusy)}
                        onChange={(event) => setTaskStyle(event.currentTarget.value)}
                      />
                    </label>
                    <div className="work-row">
                      <button disabled={blueprintsBusy || !brief.trim()}>生成章节建议</button>
                      <button
                        type="button"
                        disabled={
                          policyBusy ||
                          policyDirty ||
                          packsBusy ||
                          !selectedPlan ||
                          !budgetValid ||
                          !brief.trim() ||
                          evidenceMismatch ||
                          styleMismatch ||
                          (!!styleSkillId && !selectedStyleSkill)
                        }
                        onClick={() => void startWorkflow()}
                      >
                        运行工作流
                      </button>
                    </div>
                    <section className="budget-basic-panel" aria-label="任务预算（普通模式）">
                      <div className="work-row">
                        <strong>任务预算预设</strong>
                        <div className="work-row" role="group" aria-label="预算预设">
                          {(
                            Object.entries(budgetPresets) as [
                              keyof typeof budgetPresets,
                              (typeof budgetPresets)[keyof typeof budgetPresets],
                            ][]
                          ).map(([presetId, preset]) => (
                            <button
                              key={presetId}
                              type="button"
                              aria-pressed={budgetPreset === presetId}
                              onClick={() => {
                                setTokens(preset.tokens);
                                setSeconds(preset.seconds);
                                setQuality(preset.quality);
                              }}
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="budget-four-grid">
                        <label>
                          Token 上限
                          <input
                            type="number"
                            min={8192}
                            max={262144}
                            step={1}
                            value={Number.isNaN(tokens) ? '' : tokens}
                            onChange={(event) => setTokens(event.currentTarget.valueAsNumber)}
                          />
                        </label>
                        <label>
                          费用上限（美元）
                          <input
                            inputMode="decimal"
                            value={cap}
                            maxLength={14}
                            placeholder="可选"
                            onChange={(event) => setCap(event.currentTarget.value)}
                          />
                        </label>
                        <label>
                          执行时间上限（秒）
                          <input
                            type="number"
                            min={5}
                            max={600}
                            step={1}
                            value={Number.isNaN(seconds) ? '' : seconds}
                            onChange={(event) => setSeconds(event.currentTarget.valueAsNumber)}
                          />
                        </label>
                        <label>
                          最低质量要求
                          <select
                            value={quality}
                            onChange={(event) =>
                              setQuality(event.currentTarget.value as WorkflowQuality)
                            }
                          >
                            <option value="review_all">作者审阅所有发现</option>
                            <option value="no_canon_conflicts">无疑似正史冲突</option>
                            <option value="no_findings">无连贯性发现</option>
                          </select>
                        </label>
                      </div>
                      {cap !== '' && !costValid && (
                        <p role="alert">
                          设置费用上限时，请在「高级模式」中同时填写每百万 Token 最高费率。
                        </p>
                      )}
                    </section>
                    <details
                      className="story-history"
                      open={cap !== '' && !costValid ? true : undefined}
                    >
                      <summary>高级模式（上下文规模、技能、知识包、自主等级与能力限制）</summary>
                      <div className="work-row">
                        <label>
                          上下文上限（字节）{' '}
                          <input
                            type="number"
                            min={8192}
                            max={24576}
                            step={1}
                            value={Number.isNaN(contextBytes) ? '' : contextBytes}
                            onChange={(event) => setContextBytes(event.currentTarget.valueAsNumber)}
                          />
                        </label>
                        <label>
                          每百万 Token 最高费率（美元）{' '}
                          <input
                            inputMode="decimal"
                            value={rate}
                            maxLength={14}
                            onChange={(event) => setRate(event.currentTarget.value)}
                          />
                        </label>
                        <label>
                          排队优先级{' '}
                          <select
                            value={priority}
                            onChange={(event) =>
                              setPriority(event.currentTarget.value as WorkflowPriority)
                            }
                          >
                            <option value="low">低</option>
                            <option value="normal">普通</option>
                            <option value="high">高</option>
                          </select>
                        </label>
                        <label>
                          写作技能{' '}
                          <select
                            value={skillId}
                            onChange={(event) => setSkillId(event.currentTarget.value)}
                            disabled={skillsBusy}
                          >
                            <option value="">不使用自定义技能</option>
                            {skills
                              .filter((item) => item.enabled)
                              .map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.name} · 版本 {item.version}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label>
                          风格评审技能{' '}
                          <select
                            value={styleSkillId}
                            onChange={(event) => setStyleSkillId(event.currentTarget.value)}
                            disabled={skillsBusy || (autoPlan && (policyDirty || policyBusy))}
                          >
                            <option value="">不使用自定义技能</option>
                            {skills
                              .filter((item) => item.enabled)
                              .map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.name} · 版本 {item.version}
                                </option>
                              ))}
                          </select>
                        </label>
                        {skillCursor && (
                          <button
                            type="button"
                            disabled={skillsBusy}
                            onClick={() => void loadSkills(skillCursor)}
                          >
                            更多技能
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={skillsBusy}
                          onClick={() => void loadSkills(null)}
                        >
                          刷新技能
                        </button>
                        <label>
                          章节任务自主等级{' '}
                          <select
                            value={autonomy}
                            disabled={policyBusy || packsBusy}
                            onChange={(event) => {
                              if (policyDirty && !window.confirm('放弃未保存的工作流权限修改？'))
                                return;
                              setDefinitionPolicy(undefined);
                              setPolicyError('');
                              setDeniedCapabilities([]);
                              setPolicyRefresh((revision) => revision + 1);
                              setAutonomy(
                                event.currentTarget.value as Exclude<ChapterWorkflowAutonomy, 'L1'>,
                              );
                            }}
                          >
                            {(['L2', 'L3', 'L4'] as const).map((level) => (
                              <option key={level} value={level}>
                                {chapterAutonomyLabels[level]}
                              </option>
                            ))}
                          </select>
                        </label>
                        {!autoPlan && (
                          <label>
                            工作流{' '}
                            <select
                              value={planChoice}
                              disabled={!draftingPlans.length || policyBusy || packsBusy}
                              onChange={(event) => {
                                if (policyDirty && !window.confirm('放弃未保存的工作流权限修改？'))
                                  return;
                                setDefinitionPolicy(undefined);
                                setPolicyError('');
                                setPlanChoice(event.currentTarget.value);
                                setDeniedCapabilities([]);
                              }}
                            >
                              {!draftingPlans.length && <option value="">暂无可选计划</option>}
                              {draftingPlans.map((plan) => (
                                <option value={plan.id} key={plan.id}>
                                  {plan.name
                                    ? `${plan.name} · 版本 ${plan.version}`
                                    : workflowLabel(plan.id)}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                        <label>
                          工作流研究范围{' '}
                          <select
                            value={packId}
                            disabled={packsBusy || (autoPlan && (policyDirty || policyBusy))}
                            onChange={(event) => setPackId(event.currentTarget.value)}
                          >
                            <option value="">自动检索当前分支</option>
                            {packs
                              .filter((item) => item.enabled)
                              .map((item) => (
                                <option value={item.id} key={item.id}>
                                  {item.name} · 版本 {item.version}
                                </option>
                              ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          disabled={packsBusy || (autoPlan && (policyDirty || policyBusy))}
                          onClick={() => void loadPacks(null)}
                        >
                          {packs.length ? '刷新知识包' : '读取知识包'}
                        </button>
                        {packCursor && (
                          <button
                            type="button"
                            disabled={packsBusy}
                            onClick={() => void loadPacks(packCursor)}
                          >
                            更多知识包
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={blueprintsBusy}
                          onClick={async () => {
                            setBlueprintsBusy(true);
                            setError('');
                            try {
                              setBlueprints(
                                (await workspace('blueprint.list', { projectId, branchId })).filter(
                                  (item) => item.status === 'CONFIRMED',
                                ),
                              );
                              setBlueprint(undefined);
                            } catch (cause) {
                              setError(explain(cause));
                            } finally {
                              setBlueprintsBusy(false);
                            }
                          }}
                        >
                          读取已确认蓝图
                        </button>
                        {!!blueprints.length && (
                          <label>
                            创作蓝图{' '}
                            <select
                              disabled={blueprintsBusy}
                              value={blueprint?.id ?? ''}
                              onChange={async (event) => {
                                const option = blueprints.find(
                                  (item) => item.id === event.currentTarget.value,
                                );
                                setBlueprint(undefined);
                                if (!option) return;
                                setBlueprintsBusy(true);
                                setError('');
                                try {
                                  setBlueprint(
                                    await workspace('blueprint.readRevision', {
                                      projectId,
                                      branchId,
                                      blueprintId: option.id,
                                      version: option.version,
                                    }),
                                  );
                                } catch (cause) {
                                  setError(explain(cause));
                                } finally {
                                  setBlueprintsBusy(false);
                                }
                              }}
                            >
                              <option value="">不采用蓝图</option>
                              {blueprints.map((item) => (
                                <option value={item.id} key={item.id}>
                                  {item.updated_at.slice(0, 16).replace('T', ' ')} ·{' '}
                                  {item.id.slice(0, 8)} · 版本 {item.version}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                        {blueprint?.confirmed_text && (
                          <details>
                            <summary>查看选中的蓝图内容</summary>
                            <textarea
                              aria-label="已确认蓝图内容"
                              readOnly
                              rows={5}
                              value={blueprint.confirmed_text}
                            />
                          </details>
                        )}
                        {selectedPlan && (
                          <details>
                            <summary>
                              {autoPlan ? `自动选定：${workflowLabel(definition)}` : '执行步骤'}
                            </summary>
                            <ol>
                              {selectedPlan.plan.map((step) => (
                                <li key={step.id}>{workflowStepLabel(step.id)}</li>
                              ))}
                            </ol>
                          </details>
                        )}
                        {selectedPlan && (
                          <details data-unsaved-work={policyDirty || undefined}>
                            <summary>此分支的工作流权限</summary>
                            {policyError && <p role="alert">{policyError}</p>}
                            {!policy && !policyError && <p role="status">正在读取工作流权限…</p>}
                            {policy && (
                              <fieldset disabled={policyBusy || (autoPlan && packsBusy)}>
                                <legend>禁用能力和工具</legend>
                                {modelSteps.map((step) => (
                                  <label className="work-row" key={step.id}>
                                    <input
                                      type="checkbox"
                                      checked={policy.draft.includes(step.capability)}
                                      onChange={(event) =>
                                        setDefinitionPolicy({
                                          ...policy,
                                          draft: event.currentTarget.checked
                                            ? [...policy.draft, step.capability].sort()
                                            : policy.draft.filter(
                                                (value) => value !== step.capability,
                                              ),
                                        })
                                      }
                                    />
                                    {workflowPermissionLabel(step.id)}
                                  </label>
                                ))}
                              </fieldset>
                            )}
                            <button
                              type="button"
                              disabled={policyBusy || !policyDirty}
                              onClick={() => void saveDefinitionPolicy()}
                            >
                              保存工作流权限
                            </button>
                            <button
                              type="button"
                              disabled={policyBusy || (!policy && !policyError)}
                              onClick={() => {
                                if (policyDirty && !window.confirm('放弃未保存的工作流权限修改？'))
                                  return;
                                setDefinitionPolicy(undefined);
                                setPolicyError('');
                                setPolicyRefresh((value) => value + 1);
                              }}
                            >
                              刷新工作流权限
                            </button>
                          </details>
                        )}
                        {modelSteps.length > 0 && (
                          <details>
                            <summary>
                              本次任务权限{inheritedCount ? ` · 继承 ${inheritedCount} 项禁用` : ''}
                              {taskDenials.length ? ` · 本次禁用 ${taskDenials.length} 项` : ''}
                            </summary>
                            <fieldset>
                              <legend>本次禁用的能力和工具</legend>
                              {modelSteps.map((step) => (
                                <label className="work-row" key={step.id}>
                                  <input
                                    type="checkbox"
                                    checked={deniedCapabilities.includes(step.capability)}
                                    onChange={(event) =>
                                      setDeniedCapabilities(
                                        event.currentTarget.checked
                                          ? [...deniedCapabilities, step.capability].sort()
                                          : deniedCapabilities.filter(
                                              (itemId) => itemId !== step.capability,
                                            ),
                                      )
                                    }
                                  />
                                  {workflowPermissionLabel(step.id)}
                                  {inheritedRestrictions?.[step.capability]?.length
                                    ? ` · 已禁用：${inheritedRestrictions[step.capability]?.map((source) => restrictionLabels[source]).join('、')}`
                                    : ''}
                                </label>
                              ))}
                            </fieldset>
                          </details>
                        )}
                        {(autoPlan || hasResearchReview || requireVerifiedEvidence) && (
                          <label>
                            <input
                              type="checkbox"
                              checked={requireVerifiedEvidence}
                              disabled={autoPlan && (policyDirty || policyBusy)}
                              onChange={(event) =>
                                setRequireVerifiedEvidence(event.currentTarget.checked)
                              }
                            />{' '}
                            要求已查证资料且复核无差异
                          </label>
                        )}
                        {evidenceMismatch && <p role="status">所选工作流不含研究证据复核。</p>}
                        {(autoPlan || hasStyleReview || requireNoStyleFindings) && (
                          <label>
                            <input
                              type="checkbox"
                              checked={requireNoStyleFindings}
                              disabled={autoPlan && (policyDirty || policyBusy)}
                              onChange={(event) =>
                                setRequireNoStyleFindings(event.currentTarget.checked)
                              }
                            />{' '}
                            要求风格评审未发现差异
                          </label>
                        )}
                        {styleMismatch && <p role="status">所选工作流不含风格评审。</p>}
                      </div>
                    </details>
                  </fieldset>
                </form>
              ) : (
                <p>已归档作品为只读状态，无法发起 AI 生成。</p>
              )}
              {busy && <p role="status">模型正在生成章节建议…</p>}
              {error && <p role="alert">{error}</p>}
              {flow && (
                <p role="status">
                  {flowStatus} · <a href={`#/command?workflow=${flow}`}>查看工作流</a>
                </p>
              )}
              {workflowText && (
                <section aria-label="已接受的工作流建议" className="story-history">
                  <label>
                    已接受的工作流建议 <textarea readOnly rows={8} value={workflowText} />
                  </label>
                  {!readOnly && (
                    <button
                      type="button"
                      disabled={!saved || saving || manuscript === workflowText}
                      onClick={() => {
                        if (
                          manuscript.trim() &&
                          !window.confirm('将建议载入编辑器？已保存版本不会改变。')
                        )
                          return;
                        setManuscript(workflowText);
                        if (workflowId) setAdopted({ workflowId });
                      }}
                    >
                      载入编辑器
                    </button>
                  )}
                </section>
              )}
              {result && (
                <div className="story-history">
                  <p role="status">未保存的模型建议 · {result.trace.model}</p>
                  <label>
                    建议正文
                    <textarea readOnly rows={10} value={result.text} />
                  </label>
                  {!readOnly && (
                    <button
                      type="button"
                      disabled={!saved || saving || manuscript === result.text}
                      onClick={() => {
                        if (
                          !manuscript.trim() ||
                          window.confirm('将建议载入正文编辑区？已保存的版本不会改变。')
                        ) {
                          setManuscript(result.text);
                          setAdopted({
                            writerJobId: result.jobId,
                            ...(result.blueprint ? { blueprint: result.blueprint } : {}),
                          });
                        }
                      }}
                    >
                      采用建议到编辑区
                    </button>
                  )}
                  <details>
                    <summary>来源与模型用量</summary>
                    {result.context.manifest.viewpoint && (
                      <p>
                        角色视角 · 未知事实 {result.context.manifest.viewpoint.withheld_facts}{' '}
                        项已排除 · 通用故事备注未纳入
                      </p>
                    )}
                    <p>
                      输入 Token：{result.trace.input_tokens ?? '未报告'}；输出 Token：
                      {result.trace.output_tokens ?? '未报告'}
                    </p>
                    <ContextSources
                      key={result.trace.id}
                      manifest={result.context.manifest}
                      sources={result.context.components}
                      scope={{ projectId, branchId, chapterId: id }}
                    />
                  </details>
                </div>
              )}
            </div>
          )}

          {drawerTab === 'style' && (
            <StyleProfile
              projectId={projectId}
              branchId={branchId}
              chapterId={id}
              layer="chapter"
              readOnly={readOnly}
            />
          )}
        </div>
      </aside>
    </div>
  );
}
