import { EditorView } from '@codemirror/view';
import {
  useCallback,
  useEffect,
  useMemo,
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
import { useToast } from './ui/ToastProvider';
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
import { buildInlineDiffRows } from './approval-diff';
import { InlineRewriteBar, POLISH_CLICHES } from './ui/InlineRewriteBar';
import { scanProseCliches } from './ui/narrative-diagnostics';
import { WRITING_DELTA_EVENT } from './ui/GoalBar';
import { InlineConfirmation, type PendingConfirmation } from './ui/RewindOverlay';
import { isImeComposing } from './ui/commands';
import {
  extractContextEntities,
  INLINE_AI_PRESETS,
  mergeAiPatchIntoDraft,
  type PatchMergeMode,
} from './ui/editor-helpers';
import { ManuscriptEditor, type ManuscriptEditorHandle } from './ui/ManuscriptEditor';
import {
  Check,
  Download,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Save,
  Sparkles,
  X,
} from './ui/icons';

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

const AUTOSAVE_KEY = 'novelos.chapterAutosave';
const GHOST_KEY = 'novelos.chapterGhostCompletion';

function preferenceEnabled(key: string) {
  try {
    return localStorage.getItem(key) !== 'off';
  } catch {
    return true;
  }
}

function persistPreference(key: string, enabled: boolean) {
  try {
    localStorage.setItem(key, enabled ? 'on' : 'off');
  } catch {
    // The in-memory preference remains usable in this window.
  }
}

export function scheduleManuscriptAutosave(
  clock: Pick<Window, 'setTimeout' | 'clearTimeout'>,
  canSave: () => boolean,
  save: () => void,
) {
  const timer = clock.setTimeout(() => {
    if (canSave()) save();
  }, 2500);
  return () => clock.clearTimeout(timer);
}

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
  const toast = useToast();
  const [digesting, setDigesting] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [editorFont, setEditorFont] = useState<'sm' | 'md' | 'lg'>('md');
  const [editorSerif, setEditorSerif] = useState(false);
  const [indentParagraph, setIndentParagraph] = useState(true);
  const [measureIc, setMeasureIc] = useState<34 | 38 | 42>(38);
  const [focusMode, setFocusMode] = useState(false);
  const [classicTextarea, setClassicTextarea] = useState(false);
  const [inlineAiOpen, setInlineAiOpen] = useState(false);
  const [inlinePrompt, setInlinePrompt] = useState('');
  const [inlineBusy, setInlineBusy] = useState(false);
  const [inlineError, setInlineError] = useState('');
  const [inlinePatch, setInlinePatch] = useState<{
    text: string;
    jobId: string;
    model: string;
    sourceText: string;
    selection: { from: number; to: number };
  }>();
  const inlineAbortRef = useRef<AbortController | null>(null);
  const [compiledContext, setCompiledContext] = useState<ChapterContext>();
  const [contextBusy, setContextBusy] = useState(false);
  const [contextError, setContextError] = useState('');
  const editorRef = useRef<ManuscriptEditorHandle>(null);
  const rewriteInput = useRef<HTMLInputElement>(null);
  const [ghostEnabled, setGhostEnabled] = useState(() => preferenceEnabled(GHOST_KEY));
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
  async function digestChapter() {
    setDigesting(true);
    try {
      const chapter = await workspace('story.read', target);
      const result = await workspace('memgraph.digestChapter', {
        projectId: target.projectId,
        branchId: target.branchId,
        chapterNum: Math.max(1, chapter.order ?? 1),
        chapterTitle: title,
        content: manuscript.slice(0, 12000),
      });
      toast.push(result.summary, { tone: 'success' });
    } catch (cause) {
      toast.push(explain(cause), { tone: 'error' });
    } finally {
      setDigesting(false);
    }
  }
  const [saving, setSaving] = useState(false);
  const [autosave, setAutosave] = useState(() => preferenceEnabled(AUTOSAVE_KEY));
  const [automaticSave, setAutomaticSave] = useState(false);
  const [savedAt, setSavedAt] = useState<Date>();
  const [composing, setComposing] = useState(false);
  const compositionRef = useRef(false);
  const compositionEndTimer = useRef(0);
  const editorHost = useRef<HTMLDivElement>(null);
  const savingRef = useRef(false);
  const [failedContent, setFailedContent] = useState<string>();
  const [baseline, setBaseline] = useState<number>();
  const [loadedChapter, setLoadedChapter] = useState<string>();
  const chapterLoad = useRef(0);
  const reportedCount = useRef<number | undefined>(undefined);
  const [confirmation, setConfirmation] = useState<PendingConfirmation>();
  const confirmAction = (message: string, action: () => void) =>
    setConfirmation({ message, action });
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
  const chapterKey = `${projectId}/${branchId}/${id}/${version}`;
  const chapterReady = chapterKey === loadedChapter;
  const requestGhost = useCallback(
    async (beforeCursor: string, afterCursor: string) => {
      if (compositionRef.current) return '';
      const result = await workspace('writer.ghostComplete', {
        projectId,
        branchId,
        beforeCursor,
        afterCursor,
        chapterTitle: title,
      });
      return result.suggestion;
    },
    [projectId, branchId, title],
  );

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
    chapterLoad.current++;
    setAdopted(undefined);
    setBaseline(undefined);
    setSavedAt(undefined);
    setFailedContent(undefined);
    void workspace('story.manuscriptRead', { projectId, branchId, id, version, revision: null })
      .then((value) => {
        if (!mounted) return;
        setSaved(value);
        setManuscript(value.content);
        const initialCount = countManuscriptStats(value.content).nonSpaceChars;
        reportedCount.current = initialCount;
        setBaseline(initialCount);
        setLoadedChapter(chapterKey);
        setPrevious(Math.max(1, value.revision - 1));
      })
      .catch((cause: unknown) => {
        if (mounted) setManuscriptError(explain(cause));
      });
    return () => {
      mounted = false;
      chapterLoad.current++;
    };
  }, [projectId, branchId, id, version, chapterKey]);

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

  const isComposing = useCallback(() => {
    const host = editorHost.current;
    return (
      compositionRef.current || (host !== null && EditorView.findFromDOM(host)?.composing === true)
    );
  }, []);

  const save = useCallback(
    async (automatic = false) => {
      if (
        !saved ||
        !chapterReady ||
        savingRef.current ||
        readOnly ||
        isComposing() ||
        saved.content === manuscript
      )
        return;
      const load = chapterLoad.current;
      savingRef.current = true;
      setSaving(true);
      setAutomaticSave(automatic);
      setManuscriptError('');
      try {
        const value = await workspace('story.manuscriptSave', {
          projectId,
          branchId,
          id,
          version,
          expected: saved.revision,
          content: manuscript,
          ...adopted,
        });
        if (load !== chapterLoad.current) return;
        setSaved(value);
        setSavedAt(new Date());
        setFailedContent(undefined);
        setAdopted((current) => (current === adopted ? undefined : current));
        setPrevious(Math.max(1, value.revision - 1));
        setHistory(undefined);
      } catch (cause) {
        if (load !== chapterLoad.current) return;
        setFailedContent(manuscript);
        setManuscriptError(
          adopted && cause === 'NOT_FOUND'
            ? '建议已过期或来源已变更。请重新生成并采用建议；当前正文未丢失。'
            : explain(cause),
        );
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [
      saved,
      chapterReady,
      readOnly,
      isComposing,
      manuscript,
      projectId,
      branchId,
      id,
      version,
      adopted,
    ],
  );

  useEffect(() => {
    if (
      !autosave ||
      readOnly ||
      !saved ||
      !chapterReady ||
      saved.content === manuscript ||
      saving ||
      composing ||
      failedContent === manuscript
    )
      return;
    return scheduleManuscriptAutosave(
      window,
      () => !isComposing(),
      () => void save(true),
    );
  }, [
    autosave,
    readOnly,
    saved,
    chapterReady,
    manuscript,
    saving,
    composing,
    failedContent,
    isComposing,
    save,
  ]);

  useEffect(() => () => window.clearTimeout(compositionEndTimer.current), []);

  function changeAutosave(enabled: boolean) {
    setAutosave(enabled);
    persistPreference(AUTOSAVE_KEY, enabled);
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

  useEffect(() => {
    setInlineBusy(false);
    setInlineError('');
    setInlinePatch(undefined);
    return () => {
      inlineAbortRef.current?.abort();
      inlineAbortRef.current = null;
    };
  }, [chapterKey]);

  async function requestInlinePatch(
    customPrompt?: string,
    selection?: { from: number; to: number; text: string },
  ) {
    const promptText = (customPrompt ?? inlinePrompt).trim();
    if (readOnly || inlineAbortRef.current || !promptText) return;
    const sel = selection ?? editorRef.current?.getSelection() ?? { from: 0, to: 0, text: '' };
    if (sel.text.length > 1800) {
      setInlineError('局部改写每次最多 1,800 个字符，请缩小选区后重试。');
      return;
    }
    const scopedBrief = sel.text.trim()
      ? `${promptText}\n\n【当前选中片段】\n${sel.text}`
      : promptText;

    const controller = new AbortController();
    inlineAbortRef.current = controller;
    setInlineBusy(true);
    setInlineError('');
    setInlinePatch(undefined);
    try {
      const source = blueprint
        ? { blueprint: { id: blueprint.id, version: blueprint.version } }
        : {};
      const { jobId } = await workspace('story.writerStart', {
        ...target,
        ...source,
        brief: scopedBrief,
        taskStyle: taskStyle.trim(),
      });
      for (let attempt = 0; attempt < 150 && !controller.signal.aborted; attempt++) {
        const reply = await workspace('story.writerPoll', { ...target, ...source, jobId });
        if (controller.signal.aborted) return;
        if (reply.status === 'ready') {
          setInlinePatch({
            text: reply.preview.text,
            jobId,
            model: reply.preview.trace.model,
            sourceText: manuscript,
            selection: { from: sel.from, to: sel.to },
          });
          return;
        }
        await new Promise<void>((resolve) => window.setTimeout(resolve, 600));
      }
      if (!controller.signal.aborted) throw 'MODEL_UNAVAILABLE';
    } catch (cause) {
      if (!controller.signal.aborted) setInlineError(explain(cause));
    } finally {
      if (inlineAbortRef.current === controller) inlineAbortRef.current = null;
      if (!controller.signal.aborted) setInlineBusy(false);
    }
  }

  function applyInlinePatch(mode: PatchMergeMode) {
    if (!inlinePatch || readOnly) return;
    if (mode !== 'append' && inlinePatch.sourceText !== manuscript) {
      setInlineError('生成预览后正文已修改，请重新生成后再替换。');
      return;
    }
    const next = mergeAiPatchIntoDraft(manuscript, inlinePatch.text, mode, inlinePatch.selection);
    setManuscript(next);
    setAdopted({ writerJobId: inlinePatch.jobId });
    setInlinePatch(undefined);
    setInlineAiOpen(false);
    setInlinePrompt('');
    editorRef.current?.focus();
  }

  function locateQuote(quote: string, label: string, nextOccurrence?: number) {
    const occurrence = nextOccurrence ?? (located?.quote === quote ? located.occurrence + 1 : 0);
    const match = locateQuoteRange(manuscript, quote, occurrence);
    if (!match) {
      setLocated({ quote, label, occurrence: 0, missing: true });
      return;
    }
    setLocated({ quote, label, occurrence: match.matchIndex, missing: false });
    editorRef.current?.selectRange(match.start, match.end);
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (isComposing() || isImeComposing(event.nativeEvent)) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void save();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'j' && !readOnly) {
      event.preventDefault();
      setInlineAiOpen((v) => !v);
    } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && inlinePatch) {
      event.preventDefault();
      const mode: PatchMergeMode =
        inlinePatch.selection.to > inlinePatch.selection.from ? 'replace_selection' : 'append';
      applyInlinePatch(mode);
    } else if (event.key === 'F11') {
      event.preventDefault();
      setFocusMode((v) => !v);
    } else if (event.key === 'Escape') {
      if (inlinePatch) {
        event.preventDefault();
        setInlinePatch(undefined);
      } else if (inlineAiOpen) {
        event.preventDefault();
        setInlineAiOpen(false);
      } else if (focusMode) {
        event.preventDefault();
        setFocusMode(false);
      }
    }
  }

  const contextEntities = useMemo(() => extractContextEntities(compiledContext), [compiledContext]);
  const patchDiffRows = useMemo(() => {
    if (!inlinePatch) return [];
    const baseText =
      inlinePatch.selection.to > inlinePatch.selection.from
        ? manuscript.slice(inlinePatch.selection.from, inlinePatch.selection.to)
        : '';
    return buildInlineDiffRows(baseText, inlinePatch.text);
  }, [inlinePatch, manuscript]);

  const stats = useMemo(() => countManuscriptStats(manuscript), [manuscript]);
  const diagnostics = useMemo(() => scanProseCliches(manuscript), [manuscript]);

  function polishCliches() {
    const selection = editorRef.current?.getSelection();
    if (selection?.text.trim()) {
      void requestInlinePatch(POLISH_CLICHES, selection);
      return;
    }
    // Preview the first affected paragraph. Bound long paragraphs to the local rewrite budget.
    const first = Math.min(...diagnostics.hits.map((hit) => hit.offsets[0]));
    if (!Number.isFinite(first)) return;
    const from = Math.max(manuscript.lastIndexOf('\n', first) + 1, first - 800);
    const newline = manuscript.indexOf('\n', first);
    const to = Math.min(newline < 0 ? manuscript.length : newline, from + 1800);
    editorRef.current?.selectRange(from, to);
    void requestInlinePatch(POLISH_CLICHES, { from, to, text: manuscript.slice(from, to) });
  }
  useEffect(() => {
    if (!chapterReady || baseline === undefined || composing || readOnly) return;
    const previous = reportedCount.current ?? baseline;
    reportedCount.current = stats.nonSpaceChars;
    if (stats.nonSpaceChars !== previous) {
      window.dispatchEvent(
        new CustomEvent(WRITING_DELTA_EVENT, { detail: stats.nonSpaceChars - previous }),
      );
    }
  }, [chapterReady, baseline, composing, readOnly, stats.nonSpaceChars]);
  const sessionNet = baseline === undefined ? 0 : stats.nonSpaceChars - baseline;
  const isDirty = chapterReady && saved !== undefined && saved.content !== manuscript;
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
      className={`workbench-main${focusMode ? ' is-focus-mode' : ''}${!drawerOpen ? ' is-drawer-closed' : ''}`}
      data-unsaved-work={isDirty || undefined}
      onKeyDown={handleEditorKeyDown}
    >
      <section className="workbench-center" aria-label="章节正文编辑区">
        <header className="workbench-editor-header">
          <div className="work-row">
            <h3>{title}</h3>
            <span
              role="status"
              className={`workbench-pill${isDirty && !saving ? ' warn' : saved?.revision && !saving ? ' ok' : ''}`}
              style={saving ? { color: 'var(--accent-primary)' } : undefined}
            >
              {saving
                ? automaticSave
                  ? '🔵 自动保存中…'
                  : '🔵 保存中…'
                : isDirty
                  ? '🟡 未保存'
                  : savedAt
                    ? `🟢 已保存 ${savedAt.toLocaleTimeString('zh-CN', { hour12: false })}`
                    : saved?.revision
                      ? `🟢 已保存 · v${saved.revision}`
                      : '尚未保存'}
            </span>
            <span className="workbench-pill">
              {stats.nonSpaceChars} 字 · {stats.paragraphs} 段
            </span>
            {baseline !== undefined && (
              <span className="workbench-pill">
                会话 {sessionNet >= 0 ? '+' : ''}
                {sessionNet} 字
              </span>
            )}
          </div>
          <div className="work-row">
            <div className="spatial-segmented" role="group" aria-label="正文字号">
              <button
                type="button"
                aria-pressed={editorFont === 'sm'}
                onClick={() => setEditorFont('sm')}
              >
                小
              </button>
              <button
                type="button"
                aria-pressed={editorFont === 'md'}
                onClick={() => setEditorFont('md')}
              >
                标
              </button>
              <button
                type="button"
                aria-pressed={editorFont === 'lg'}
                onClick={() => setEditorFont('lg')}
              >
                大
              </button>
            </div>
            <div className="spatial-segmented" role="group" aria-label="中文版心宽度">
              {([34, 38, 42] as const).map((cols) => (
                <button
                  key={cols}
                  type="button"
                  aria-pressed={measureIc === cols}
                  onClick={() => setMeasureIc(cols)}
                  title={`每行约 ${cols} 汉字`}
                >
                  {cols}字
                </button>
              ))}
            </div>
            <button
              type="button"
              aria-pressed={editorSerif}
              onClick={() => setEditorSerif((v) => !v)}
              title="切换无衬线 / 衬线正文"
            >
              {editorSerif ? '衬线' : '无衬线'}
            </button>
            <button
              type="button"
              aria-pressed={indentParagraph}
              onClick={() => setIndentParagraph((v) => !v)}
              title="切换段落首行 2em 缩进"
            >
              缩进
            </button>
            {!readOnly && (
              <button
                type="button"
                aria-pressed={inlineAiOpen}
                onClick={() => setInlineAiOpen((v) => !v)}
                title="呼出内联 AI 补丁浮条 (Ctrl+J) — 补丁层与草稿/正史严格分离"
              >
                <Sparkles size={13} strokeWidth={1.6} aria-hidden="true" />
                <span>AI 补丁</span>
              </button>
            )}
            <button
              type="button"
              aria-pressed={classicTextarea}
              onClick={() => setClassicTextarea((v) => !v)}
              title="切换 CodeMirror 6 增强编辑器 / 经典纯文本框回退模式"
            >
              {classicTextarea ? '经典框' : 'CM6'}
            </button>
            <button
              type="button"
              aria-pressed={focusMode}
              onClick={() => setFocusMode((v) => !v)}
              title="专注模式 (F11 / Esc 退出)"
            >
              {focusMode ? (
                <Minimize2 size={13} strokeWidth={1.6} aria-hidden="true" />
              ) : (
                <Maximize2 size={13} strokeWidth={1.6} aria-hidden="true" />
              )}
              <span>{focusMode ? '退出专注' : '专注'}</span>
            </button>
            {!focusMode && (
              <button
                type="button"
                className="icon-btn"
                aria-pressed={drawerOpen}
                aria-label={drawerOpen ? '收起右侧辅助抽屉' : '展开右侧辅助抽屉'}
                title={drawerOpen ? '收起辅助抽屉' : '展开辅助抽屉'}
                onClick={() => setDrawerOpen((v) => !v)}
              >
                {drawerOpen ? (
                  <PanelRightClose size={15} strokeWidth={1.6} aria-hidden="true" />
                ) : (
                  <PanelRightOpen size={15} strokeWidth={1.6} aria-hidden="true" />
                )}
              </button>
            )}
            {!readOnly && (
              <label className="work-row">
                <input
                  type="checkbox"
                  checked={ghostEnabled}
                  disabled={classicTextarea}
                  onChange={(event) => {
                    const enabled = event.currentTarget.checked;
                    setGhostEnabled(enabled);
                    persistPreference(GHOST_KEY, enabled);
                  }}
                />
                <span title="停笔 1.8 秒或按 Alt+反斜杠请求，Tab 采纳，Esc 关闭">幽灵续写</span>
              </label>
            )}
            {!readOnly && (
              <label className="work-row">
                <input
                  type="checkbox"
                  checked={autosave}
                  onChange={(event) => changeAutosave(event.currentTarget.checked)}
                />
                自动保存
              </label>
            )}
            {!readOnly && saved && (
              <button
                type="button"
                className="btn-primary"
                disabled={saving || composing || !isDirty}
                onClick={() => void save()}
              >
                <Save size={13} strokeWidth={1.6} aria-hidden="true" />
                <span>{saving ? '保存中…' : '保存 (Ctrl+S)'}</span>
              </button>
            )}
            {!readOnly && chapterReady && (
              <button
                type="button"
                className="swiss-btn"
                disabled={digesting || composing || !manuscript.trim()}
                onClick={() => void digestChapter()}
              >
                {digesting ? '整理中…' : '章后防吃书整理'}
              </button>
            )}
            {saved && saved.revision > 0 && (
              <button
                type="button"
                className="icon-btn"
                disabled={!saved.content.trim()}
                aria-label="导出已保存正文"
                title="导出已保存正文"
                onClick={() => downloadRevision(saved)}
              >
                <Download size={14} strokeWidth={1.6} aria-hidden="true" />
              </button>
            )}
          </div>
        </header>

        <div className="workbench-prose-stage prose-surface">
          <div className="workbench-prose-column" style={{ ['--measure' as string]: measureIc }}>
            {metaSlot}

            {manuscriptError && <p role="alert">{manuscriptError}</p>}
            <InlineConfirmation pending={confirmation} onClose={() => setConfirmation(undefined)} />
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

            {!readOnly && inlineAiOpen && (
              <section className="inline-ai-bar" aria-label="内联 AI 补丁指令">
                <div className="work-row" style={{ justifyContent: 'space-between' }}>
                  <div className="work-row">
                    <Sparkles size={14} strokeWidth={1.6} aria-hidden="true" />
                    <strong>内联 AI 补丁（Ctrl+J）</strong>
                    <span className="work-note">
                      结果仅进入虚线补丁预览，绝不自动覆盖草稿或正史
                    </span>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="关闭内联 AI 浮条"
                    onClick={() => setInlineAiOpen(false)}
                  >
                    <X size={14} strokeWidth={1.6} aria-hidden="true" />
                  </button>
                </div>
                <div className="work-row">
                  {INLINE_AI_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={inlineBusy}
                      onClick={() => {
                        setInlinePrompt(preset.instruction);
                        void requestInlinePatch(preset.instruction);
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <form
                  className="work-row"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void requestInlinePatch();
                  }}
                >
                  <input
                    style={{ flex: '1 1 240px' }}
                    disabled={inlineBusy}
                    placeholder="输入自定义续写、润色或改写指令（若已选中片段则针对选区生成）……"
                    value={inlinePrompt}
                    onChange={(event) => setInlinePrompt(event.currentTarget.value)}
                  />
                  <button
                    type="submit"
                    className="btn-primary"
                    disabled={inlineBusy || !inlinePrompt.trim()}
                  >
                    {inlineBusy ? '生成补丁中…' : '生成补丁预览'}
                  </button>
                </form>
                {inlineError && <p role="alert">{inlineError}</p>}
              </section>
            )}

            {!readOnly && inlinePatch && (
              <section className="ai-patch-layer" aria-label="AI 补丁预览层">
                <div className="ai-patch-header">
                  <div className="work-row">
                    <span className="status-stamp stamp-active">┄ AI 补丁（未入草稿）</span>
                    <span className="neural-stat-mono">{inlinePatch.model}</span>
                  </div>
                  <div className="work-row">
                    {inlinePatch.selection.to > inlinePatch.selection.from && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => applyInlinePatch('replace_selection')}
                      >
                        <Check size={13} strokeWidth={1.7} aria-hidden="true" />
                        <span>替换选区 (Ctrl+Enter)</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className={
                        inlinePatch.selection.to > inlinePatch.selection.from
                          ? undefined
                          : 'btn-primary'
                      }
                      onClick={() => applyInlinePatch('append')}
                    >
                      <Check size={13} strokeWidth={1.7} aria-hidden="true" />
                      <span>追加至草稿末尾</span>
                    </button>
                    <button type="button" onClick={() => applyInlinePatch('replace_all')}>
                      整章替换草稿
                    </button>
                    <button
                      type="button"
                      className="btn-danger"
                      onClick={() => setInlinePatch(undefined)}
                    >
                      丢弃 (Esc)
                    </button>
                  </div>
                </div>
                <div className="line-diff-table" role="region" aria-label="补丁字词预览">
                  {patchDiffRows.map((row, idx) => (
                    <div key={idx} className={`line-diff-row diff-${row.kind}`}>
                      <span className="line-diff-num">{row.beforeLine ?? ''}</span>
                      <span className="line-diff-num">{row.afterLine ?? ''}</span>
                      <span className="line-diff-sign">
                        {row.kind === 'added' ? '+' : row.kind === 'removed' ? '-' : ' '}
                      </span>
                      <span className="line-diff-text">
                        {row.segments
                          ? row.segments.map((seg, sIdx) =>
                              seg.kind === 'removed' ? (
                                <del key={sIdx} className="diff-inline-del">
                                  {seg.text}
                                </del>
                              ) : seg.kind === 'added' ? (
                                <ins key={sIdx} className="diff-inline-ins">
                                  {seg.text}
                                </ins>
                              ) : (
                                <span key={sIdx}>{seg.text}</span>
                              ),
                            )
                          : row.text || ' '}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {saved && chapterReady ? (
              <>
                <InlineRewriteBar
                  inputRef={rewriteInput}
                  busy={inlineBusy}
                  readOnly={readOnly}
                  onTrigger={(instruction) => void requestInlinePatch(instruction)}
                />
                {inlineBusy && <small role="status">正在生成改写预览…</small>}
                {inlineError && !inlineAiOpen && <p role="status">{inlineError}</p>}
                <div
                  ref={editorHost}
                  onCompositionStartCapture={() => {
                    window.clearTimeout(compositionEndTimer.current);
                    compositionRef.current = true;
                    setComposing(true);
                  }}
                  onCompositionEndCapture={(event) => {
                    const host = event.currentTarget;
                    window.clearTimeout(compositionEndTimer.current);
                    compositionEndTimer.current = window.setTimeout(() => {
                      const view = EditorView.findFromDOM(host);
                      // CodeMirror can commit the IME text without a final onChange notification.
                      if (view) setManuscript(view.state.doc.toString());
                      compositionRef.current = false;
                      setComposing(false);
                    }, 60);
                  }}
                >
                  <ManuscriptEditor
                    key={chapterKey}
                    ref={editorRef}
                    value={manuscript}
                    readOnly={readOnly}
                    entities={contextEntities}
                    fallbackTextarea={classicTextarea}
                    className={`${editorFont !== 'md' ? `font-${editorFont}` : 'font-md'}${editorSerif ? ' font-serif' : ''}${indentParagraph ? ' has-indent' : ''}`}
                    onChange={setManuscript}
                    ghostRequest={ghostEnabled && !readOnly ? requestGhost : undefined}
                    onFocusRewrite={
                      readOnly || inlineBusy ? undefined : () => rewriteInput.current?.focus()
                    }
                    onTriggerInlineAi={readOnly ? undefined : () => setInlineAiOpen((v) => !v)}
                  />
                </div>
                <div className="work-row workbench-editor-footer">
                  <details>
                    <summary className="workbench-pill">
                      文风体检 ·{' '}
                      {diagnostics.total ? `发现 ${diagnostics.total} 处套话` : '未发现套话'}
                    </summary>
                    {diagnostics.total > 0 && (
                      <>
                        <ul>
                          {diagnostics.hits.map(({ phrase, count, tip }) => (
                            <li key={phrase}>
                              <strong>
                                {phrase} × {count}
                              </strong>{' '}
                              · {tip}
                            </li>
                          ))}
                        </ul>
                        {!readOnly && (
                          <button
                            type="button"
                            disabled={inlineBusy}
                            onClick={polishCliches}
                            title="预览选区或首个命中段落的改写"
                          >
                            去 AI 味润色
                          </button>
                        )}
                      </>
                    )}
                  </details>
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
                                const load = () => {
                                  if (savingRef.current || isComposing()) return;
                                  setManuscript(history.content);
                                  setAdopted(undefined);
                                };
                                if (isDirty)
                                  confirmAction('用所选历史版本替换尚未保存的正文？', load);
                                else load();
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
          </div>
        </div>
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
                  <div role="group" aria-label="写作任务" inert={busy} aria-disabled={busy}>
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
                              const level = event.currentTarget.value as Exclude<
                                ChapterWorkflowAutonomy,
                                'L1'
                              >;
                              const switchLevel = () => {
                                setDefinitionPolicy(undefined);
                                setPolicyError('');
                                setDeniedCapabilities([]);
                                setPolicyRefresh((revision) => revision + 1);
                                setAutonomy(level);
                              };
                              if (policyDirty)
                                confirmAction('放弃未保存的工作流权限修改？', switchLevel);
                              else switchLevel();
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
                                const nextPlan = event.currentTarget.value;
                                const switchPlan = () => {
                                  setDefinitionPolicy(undefined);
                                  setPolicyError('');
                                  setPlanChoice(nextPlan);
                                  setDeniedCapabilities([]);
                                };
                                if (policyDirty)
                                  confirmAction('放弃未保存的工作流权限修改？', switchPlan);
                                else switchPlan();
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
                              <div role="group" aria-label="禁用能力和工具">
                                <strong>禁用能力和工具</strong>
                                {modelSteps.map((step) => (
                                  <label className="work-row" key={step.id}>
                                    <input
                                      type="checkbox"
                                      checked={policy.draft.includes(step.capability)}
                                      disabled={policyBusy || (autoPlan && packsBusy)}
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
                              </div>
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
                                const refresh = () => {
                                  setDefinitionPolicy(undefined);
                                  setPolicyError('');
                                  setPolicyRefresh((value) => value + 1);
                                };
                                if (policyDirty)
                                  confirmAction('放弃未保存的工作流权限修改？', refresh);
                                else refresh();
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
                            <div role="group" aria-label="本次禁用的能力和工具">
                              <strong>本次禁用的能力和工具</strong>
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
                            </div>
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
                  </div>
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
                        const adopt = () => {
                          if (savingRef.current || isComposing()) return;
                          setManuscript(workflowText);
                          if (workflowId) setAdopted({ workflowId });
                        };
                        if (manuscript.trim())
                          confirmAction('将建议载入编辑器？已保存版本会保留。', adopt);
                        else adopt();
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
                        const adopt = () => {
                          if (savingRef.current || isComposing()) return;
                          setManuscript(result.text);
                          setAdopted({
                            writerJobId: result.jobId,
                            ...(result.blueprint ? { blueprint: result.blueprint } : {}),
                          });
                        };
                        if (manuscript.trim())
                          confirmAction('将建议载入正文编辑区？已保存版本会保留。', adopt);
                        else adopt();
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
