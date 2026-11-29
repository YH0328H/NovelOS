import { ConfirmButton, FormCard, useConfirmAction } from './ui/ConfirmPopover';
import { useEffect, useRef, useState } from 'react';
import type {
  DesktopOperations,
  ScopedRestrictionLevel,
  WorkflowAction,
  WorkflowDetail,
  WorkflowState,
  WorkflowSummary,
} from '../../../packages/shared-types/desktop-workspace';
import { ContextSources, continuityLabel } from './ChapterContinuity';
import { explain, workspace } from './workspace-api';
import { exportChapterAnalysis } from './workspace-export';

const states: Record<WorkflowState, string> = {
  Queued: '等待运行',
  Running: '运行中',
  Paused: '已暂停',
  Interrupted: '已中断',
  Cancelled: '已取消',
  Failed: '失败',
  Reviewing: '待作者确认',
  Completed: '已接受建议',
};
const actionLabels: Record<WorkflowAction, string> = {
  pause: '暂停',
  resume: '继续运行',
  retry: '重试失败节点',
  cancel: '取消任务',
  accept: '接受建议',
};
const actions: Partial<Record<WorkflowState, WorkflowAction[]>> = {
  Queued: ['resume', 'cancel'],
  Running: ['pause', 'cancel'],
  Paused: ['resume', 'cancel'],
  Interrupted: ['resume', 'cancel'],
  Failed: ['retry', 'cancel'],
  Reviewing: ['accept', 'cancel'],
};
const stepLabel: Record<string, string> = {
  context: '编译上下文',
  write: '生成草稿',
  continuity: '连贯性检查',
  style: '风格评审',
  research: '研究证据复核',
  review: '作者确认',
  specialist_generate: '专业分析',
  specialist_assess: '独立复核',
};
export const workflowStepLabel = (id: string) => stepLabel[id] ?? id;
export const workflowPermissionLabel = (id: string) =>
  id === 'research.locate_citations' ? '本地引文核验' : workflowStepLabel(id);
export const workflowPermissions = (plan: WorkflowDetail['plan']) =>
  plan
    .filter((step) => !['context', 'review'].includes(step.id))
    .flatMap((step) => [step, ...(step.tools ?? []).map((id) => ({ id, capability: id }))]);
export const savedAnalysisPlans = {
  'chapter.saved_analysis.v1': '连贯性',
  'chapter.saved_style_analysis.v1': '连贯性与风格',
  'chapter.saved_research_analysis.v1': '连贯性与证据',
  'chapter.saved_comprehensive_analysis.v1': '连贯性、风格与证据',
} as const;
const plans: Record<string, string> = {
  'chapter.reviewed_draft.v1': '写作与连贯性检查',
  'chapter.style_review.v1': '写作、连贯性与风格评审',
  'chapter.research_review.v1': '写作、连贯性与证据复核',
  'chapter.comprehensive_review.v1': '写作、连贯性、风格与证据复核',
  ...Object.fromEntries(
    Object.entries(savedAnalysisPlans).map(([id, label]) => [id, `正文分析：${label}`]),
  ),
  'story.specialist.v1': '专业 Agent',
  'story.specialist_evaluated.v1': '专业 Agent 与独立复核',
};
export const workflowLabel = (id: string) => plans[id] ?? id;
const attemptLabel: Record<string, string> = {
  Running: '运行中',
  Succeeded: '完成',
  Failed: '失败',
  Interrupted: '已中断',
};
const rateLimitLabel = '模型服务限流';
const errorLabel: Record<string, string> = {
  SOURCE_CHANGED: '源版本或参考资料已变更，请发起新任务。',
  WORKFLOW_BUDGET: '已达到任务时间或 Token 限制。',
  WORKFLOW_SHARED_BUDGET: '工作流已暂停：作品或全局每日 Token 额度不足。',
  MODEL_SHARED_BUDGET: '模型调用已停止：作品或全局每日 Token 额度不足。',
  MODEL_LOCAL_NOT_INSTALLED: '所选 Ollama 模型未安装。',
  MODEL_LOCAL_UNREACHABLE: '无法连接本机 Ollama。',
  MODEL_AUTH: '模型服务拒绝了凭据，请检查 API Key 和模型权限。',
  MODEL_AUTHORIZATION_CHANGED: '模型连接或会话授权已变更，请确认模型设置后重新运行。',
  MODEL_REMOTE_DISABLED: '当前远程连接未授权处理作品内容。',
  MODEL_RATE_LIMIT: '模型服务限制了请求，请检查额度或稍后重试。',
  MODEL_OUTPUT_TRUNCATED:
    '模型输出达到长度上限被截断（若使用推理模型，思考过程可能占满输出额度）。',
  MODEL_INVALID_RESPONSE:
    '模型未返回符合约定结构的有效 JSON 结果，请在模型设置中核对兼容参数或更换模型。',
  MODEL_EVIDENCE_MISMATCH: '模型引用的原文片段或资料编号与当前快照不匹配，已拒绝采纳。',
  WORKFLOW_CAPABILITY_RESTRICTED: '当前权限设置已禁用此模型能力。',
  AGENT_DEFINITION_CHANGED: '自定义 Agent 已停用或更新，请重新选择版本。',
  WORKFLOW_CONTEXT_LIMIT: '必需的章节资料超出上下文上限，请提高额度后重试。',
  WORKFLOW_SOURCE_CHANGED: '写作或评审所用的资料已变更，请打开章节重新运行工作流。',
  CONTINUITY_INPUT_LIMIT: '正文与参考资料超出本次检查的输入上限，未截断或发送正文。',
  KNOWLEDGE_PACK_NO_VERIFIED_SOURCES: '所选知识包没有仍为当前版本的已查证资料。',
  WORKFLOW_KNOWLEDGE_PACK_EMPTY: '所选知识包没有可纳入上下文的已查证资料。',
  FORBIDDEN: '授权已失效。',
  NODE_FAILED: '模型或节点执行失败。',
};
const restrictionNames = {
  author: '作者',
  project: '作品',
  branch: '分支',
  workflow: '此工作流',
  task: '此任务',
  agent: 'Agent 设置',
};

function RunRestrictions({
  scope,
  plan,
  readOnly,
  terminal,
}: {
  scope: DesktopOperations['workflow.scopedRestrictionsRead'][0];
  plan: WorkflowDetail['plan'];
  readOnly: boolean;
  terminal: boolean;
}) {
  const { confirmAction, renderConfirmation } = useConfirmAction();
  const { projectId, branchId, runId } = scope;
  const [rules, setRules] = useState<DesktopOperations['workflow.scopedRestrictionsRead'][1]>();
  const [level, setLevel] = useState<ScopedRestrictionLevel>('task');
  const [draft, setDraft] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const dirty = !!rules && draft.join() !== rules[level].denied.join();
  const locked = readOnly || (terminal && level === 'task');

  useEffect(() => {
    let live = true;
    void workspace('workflow.scopedRestrictionsRead', { projectId, branchId, runId })
      .then((value) => {
        if (live) {
          setRules(value);
          setLevel('task');
          setDraft(value.task.denied);
        }
      })
      .catch((cause: unknown) => {
        if (live) setError(explain(cause));
      });
    return () => {
      live = false;
    };
  }, [projectId, branchId, runId, refresh]);

  async function save() {
    if (!rules || !dirty || locked || busy) return;
    setBusy(true);
    setError('');
    try {
      const value = await workspace('workflow.scopedRestrictionsSave', {
        ...scope,
        level,
        expected: rules[level].version,
        denied: draft,
      });
      setRules(value);
      setDraft(value[level].denied);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details>
      {renderConfirmation(busy)}
      <summary>工作流与任务权限</summary>
      <form
        data-unsaved-work={dirty || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {error && <p role="alert">{error}</p>}
        {!rules && !error && <p role="status">正在读取权限…</p>}
        <button
          type="button"
          disabled={busy || (!rules && !error)}
          onClick={() => {
            confirmAction(
              Boolean(dirty),
              '放弃未保存的权限修改？',
              () => {
                setRules(undefined);
                setError('');
                setRefresh((value) => value + 1);
              },
              '确认放弃',
            );
          }}
        >
          刷新权限
        </button>
        {rules && (
          <>
            <label>
              限制范围{' '}
              <select
                value={level}
                disabled={busy}
                onChange={(event) => {
                  const next = event.currentTarget.value as ScopedRestrictionLevel;
                  confirmAction(
                    Boolean(dirty),
                    '放弃未保存的权限修改？',
                    () => {
                      setLevel(next);
                      setDraft(rules[next].denied);
                    },
                    '确认放弃',
                  );
                }}
              >
                <option value="task">仅此任务</option>
                <option value="workflow">当前分支的此工作流</option>
              </select>
            </label>
            <FormCard heading={<>禁用能力和工具</>}>
              {workflowPermissions(plan).map((step) => {
                const sources = (Object.keys(rules) as (keyof typeof rules)[]).filter((key) =>
                  (key === level ? draft : rules[key].denied).includes(step.capability),
                );
                return (
                  <label className="work-row" key={step.id}>
                    <input
                      disabled={locked || busy}
                      type="checkbox"
                      checked={draft.includes(step.capability)}
                      onChange={(event) =>
                        setDraft(
                          event.currentTarget.checked
                            ? [...draft, step.capability].sort()
                            : draft.filter((id) => id !== step.capability),
                        )
                      }
                    />
                    {workflowPermissionLabel(step.id)} ·{' '}
                    {sources.length
                      ? sources.map((source) => restrictionNames[source]).join('、')
                      : '未受限'}
                  </label>
                );
              })}
            </FormCard>
            {!locked && <button disabled={busy || !dirty}>保存权限</button>}
          </>
        )}
      </form>
    </details>
  );
}

export const chapterAutonomyLabels = {
  L1: '仅分析 · 审阅已保存正文',
  L2: '起草待审 · 作者选计划',
  L3: '逐步确认 · 自动选计划',
  L4: '托管起草 · 自动选计划（限流可重试）',
} as const;

function stateLabel(item: WorkflowSummary) {
  if (item.state === 'Queued' && item.dispatch)
    return item.dispatch === 'Scheduled' ? '队列中' : '待手动继续';
  return item.state === 'Completed' &&
    (item.specialistRole || Object.hasOwn(savedAnalysisPlans, item.definition))
    ? '分析完成'
    : states[item.state];
}

export function WorkflowRuns({
  projectId,
  branchId,
  initial,
  readOnly,
}: {
  projectId: string;
  branchId: string;
  initial?: string;
  readOnly: boolean;
}) {
  const { confirmAction, renderConfirmation } = useConfirmAction();
  const [items, setItems] = useState<WorkflowSummary[]>([]);
  const [selected, setSelected] = useState(initial ?? '');
  const [detail, setDetail] = useState<WorkflowDetail>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const panel = useRef<HTMLElement>(null);
  const draftPreview = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    let open = true;
    let timer: number | undefined;
    async function poll() {
      try {
        const next = await workspace('workflow.list', { projectId, branchId });
        if (!open) return;
        setItems(next);
        if (selected) {
          const value = await workspace('workflow.read', { projectId, branchId, runId: selected });
          if (open) setDetail(value);
        } else if (next[0]) setSelected(next[0].id);
      } catch (cause) {
        if (open) setError(explain(cause));
      } finally {
        if (open) timer = window.setTimeout(() => void poll(), 2500);
      }
    }
    void poll();
    return () => {
      open = false;
      window.clearTimeout(timer);
    };
  }, [projectId, branchId, selected, refresh]);

  async function control(action: WorkflowAction, budget?: { tokens: number; seconds: number }) {
    if (busy || !detail || detail.id !== selected) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const reply = await workspace('workflow.control', {
        projectId,
        branchId,
        runId: selected,
        action,
        commandId: crypto.randomUUID(),
        ...(budget ? { budget } : {}),
      });
      if (reply.waitReason) setNotice(explain(reply.waitReason));
      else if (reply.state === 'Queued') setNotice('已加入运行队列。');
      setRefresh((value) => value + 1);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  const result = detail?.attempts.find(
    (node) => node.node_id === 'write' && node.state === 'Succeeded',
  )?.output;
  const review = detail?.attempts.find(
    (node) => node.node_id === 'continuity' && node.state === 'Succeeded',
  )?.output;
  const style = detail?.attempts.find(
    (node) => node.node_id === 'style' && node.state === 'Succeeded',
  )?.output?.observations;
  const research = detail?.attempts.find(
    (node) => node.node_id === 'research' && node.state === 'Succeeded',
  )?.output;
  const qualityBlocked =
    detail && Object.values(detail.qualityGates).some((value) => value !== true);
  const budgetExhausted =
    detail?.state === 'Failed' && detail.attempts.at(-1)?.error === 'WORKFLOW_BUDGET';
  return (
    <section ref={panel} aria-label="工作流任务">
      {renderConfirmation(busy)}
      <h2>工作流任务</h2>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!items.length && !detail && <p>当前分支暂无工作流。</p>}
      {!!items.length && (
        <label>
          任务{' '}
          <select
            value={selected}
            onChange={(event) => {
              const next = event.currentTarget.value;
              confirmAction(
                Boolean(panel.current?.querySelector('[data-unsaved-work="true"]')),
                '放弃未保存的修改？',
                () => {
                  setDetail(undefined);
                  setError('');
                  setNotice('');
                  setSelected(next);
                },
                '确认放弃',
              );
            }}
          >
            <option value="" disabled>
              选择任务
            </option>
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {stateLabel(item)} · {item.definitionName ?? workflowLabel(item.definition)} ·{' '}
                {new Date(item.updatedAt).toLocaleString()}
              </option>
            ))}
            {selected && !items.some((item) => item.id === selected) && (
              <option value={selected}>指定任务</option>
            )}
          </select>
        </label>
      )}
      {detail && detail.id === selected && (
        <div className="story-history">
          <p role="status">
            {detail.state === 'Running' && detail.attempts.at(-1)?.error === 'MODEL_RATE_LIMIT'
              ? '模型服务限流 · 等待重试'
              : stateLabel(detail)}{' '}
            · {detail.specialistRole ? '档案版本' : '章节档案版本'} {detail.chapterVersion}
            {detail.request.manuscriptRevision !== undefined &&
              ` · 正文版本 ${detail.request.manuscriptRevision}`}
          </p>
          <p>{detail.request.brief}</p>
          {detail.request.taskStyle && (
            <details>
              <summary>本次任务风格</summary>
              <p>{detail.request.taskStyle}</p>
            </details>
          )}
          {detail.request.skill && (
            <SkillSource
              projectId={projectId}
              branchId={branchId}
              skill={detail.request.skill}
              label={detail.request.styleSkill === undefined ? '创作技能' : '写作技能'}
            />
          )}
          {detail.request.styleSkill && (
            <SkillSource
              projectId={projectId}
              branchId={branchId}
              skill={detail.request.styleSkill}
              label="风格评审技能"
            />
          )}
          {detail.request.autoPlan && <p>自动选定：{workflowLabel(detail.definition)}</p>}
          {detail.request.autonomy && (
            <p>自主等级：{chapterAutonomyLabels[detail.request.autonomy]}</p>
          )}
          <p>
            预算占用 {detail.budgetTokensUsed} / {detail.request.tokens} Token · 时间上限{' '}
            {detail.request.seconds} 秒
          </p>
          {detail.request.contextBytes !== undefined && (
            <p>上下文上限 {detail.request.contextBytes} 字节</p>
          )}
          <p>
            排队优先级：
            {{ low: '低', normal: '普通', high: '高' }[detail.request.priority ?? 'normal']}
          </p>
          {detail.request.rateMicros !== undefined &&
            detail.request.costCapMicros !== undefined && (
              <p>
                估算费用 $
                {((detail.budgetTokensUsed * detail.request.rateMicros) / 1e12).toFixed(6)} / $
                {(detail.request.costCapMicros / 1e6).toFixed(6)}
              </p>
            )}
          {review?.quality && (
            <p>
              {review.quality.passed ? '达到连贯性门槛' : '未达到连贯性门槛'} · 疑似正史冲突{' '}
              {review.quality.canonFindings} 项
            </p>
          )}
          <RunRestrictions
            key={detail.id}
            scope={{ projectId, branchId, runId: detail.id }}
            plan={detail.plan}
            readOnly={readOnly}
            terminal={detail.state === 'Completed' || detail.state === 'Cancelled'}
          />
          <ol className="work-list">
            {detail.plan.map((step) => {
              const attempts = detail.attempts.filter((node) => node.node_id === step.id);
              const latest = attempts.at(-1);
              return (
                <li key={step.id}>
                  <strong>{workflowStepLabel(step.id)}</strong>
                  <span>{step.agent}</span>
                  <span>
                    {step.id === 'review' && detail.state === 'Reviewing'
                      ? '待确认'
                      : latest
                        ? attemptLabel[latest.state]
                        : '未运行'}
                  </span>
                  {!!attempts.length && (
                    <details>
                      <summary>{attempts.length} 次执行</summary>
                      {attempts.map((node) => (
                        <div key={node.attempt}>
                          <p>
                            {attemptLabel[node.state]} ·{' '}
                            {node.policy.decision === 'REQUIRE_APPROVAL'
                              ? '须作者确认'
                              : node.policy.decision === 'DENY'
                                ? '未获授权'
                                : '作者已授权此步骤'}
                            {node.policy.capabilityVersion !== undefined &&
                              ` · 能力 v${node.policy.capabilityVersion}`}
                            {node.policy.restrictedCapability &&
                              ` · 已禁用：${node.policy.restrictedCapability === step.capability ? workflowStepLabel(step.id) : workflowPermissionLabel(node.policy.restrictedCapability)}`}
                            {node.policy.restrictedBy?.length
                              ? ` · 禁用来源：${node.policy.restrictedBy.map((level) => restrictionNames[level]).join('、')}`
                              : ''}
                            {node.error === 'WORKFLOW_CAPABILITY_RESTRICTED' &&
                              ' · 工作流已暂停：此模型能力被禁用。'}
                            {node.error &&
                              node.error !== 'WORKFLOW_CAPABILITY_RESTRICTED' &&
                              ` · ${node.error === 'MODEL_RATE_LIMIT' ? rateLimitLabel : (errorLabel[node.error] ?? explain(node.error))}`}
                            {node.output?.trace &&
                              ` · ${node.output.trace.model} · 输入 ${node.output.trace.input_tokens ?? '未报告'} / 输出 ${node.output.trace.output_tokens ?? '未报告'} Token`}
                          </p>
                          {node.output?.manifest && node.output.sources && (
                            <ContextSources
                              manifest={node.output.manifest}
                              sources={node.output.sources}
                              compiled={step.id === 'context'}
                              scope={{ projectId, branchId, chapterId: detail.chapterId }}
                            />
                          )}
                          {node.output?.specialistContext && (
                            <p>
                              来源档案：{node.output.specialistContext.targetTitle} · 版本{' '}
                              {node.output.specialistContext.targetVersion}
                            </p>
                          )}
                          {!!node.output?.specialistSources?.length && (
                            <ul>
                              {node.output.specialistSources.map((source) => (
                                <li key={source.source_id}>
                                  {source.title} · 版本 {source.source_version}
                                </li>
                              ))}
                            </ul>
                          )}
                          {node.output?.specialist && <p>{node.output.specialist.summary}</p>}
                        </div>
                      ))}
                    </details>
                  )}
                </li>
              );
            })}
          </ol>
          {result?.text && (
            <label>
              生成的正文建议
              <textarea ref={draftPreview} readOnly rows={10} value={result.text} />
            </label>
          )}
          {review?.findings && (
            <ul className="work-list">
              {review.findings.length === 0 && <li>本次检查未发现明显冲突。</li>}
              {review.findings.map((item, index) => (
                <li key={index}>
                  <strong>{continuityLabel(item)}</strong>
                  <p>{item.detail}</p>
                  <q>{item.manuscript_quote}</q>
                  <q>{item.source_quote}</q>
                </li>
              ))}
            </ul>
          )}
          {style && (
            <section aria-label="风格评审结果">
              <h3>风格评审</h3>
              {detail.qualityGates.style != null && (
                <p>{detail.qualityGates.style ? '达到风格门槛' : '未达到风格门槛'}</p>
              )}
              {!style.length ? (
                <p>本次未发现明确的风格差异。</p>
              ) : (
                <ul className="work-list">
                  {style.map((item, index) => (
                    <li key={index}>
                      <q>{item.quote}</q>
                      <p>{item.detail}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {research?.evidenceStatus && (
            <section aria-label="研究证据复核结果">
              <h3>研究证据复核</h3>
              {research.toolCalls?.map((call) => (
                <p key={call.tool}>
                  本地引文核验 v{call.version}
                  {call.policy?.decision === 'ALLOW' ? ' · 已授权' : ''} · 资料 {call.sourceCount}{' '}
                  份 · 定位 {call.matchedClaims} / {call.checkedClaims} 项
                </p>
              ))}
              {detail.qualityGates.research != null && (
                <p>{detail.qualityGates.research ? '达到证据门槛' : '未达到证据门槛'}</p>
              )}
              {research.evidenceStatus === 'no_sources' ? (
                <p>写作上下文未纳入已查证资料，本次未做证据比对。</p>
              ) : !research.evidenceIssues?.length ? (
                <p>在本次纳入的资料中未发现有引文支持的差异。</p>
              ) : (
                <ul className="work-list">
                  {research.evidenceIssues.map((item, index) => (
                    <li key={index}>
                      <p>{item.detail}</p>
                      <p>
                        正文：<q>{item.draft_quote}</q>
                      </p>
                      {item.locations && result?.text && (
                        <button
                          type="button"
                          onClick={() => {
                            const preview = draftPreview.current;
                            const text = result.text;
                            const range = item.locations?.draft;
                            if (!preview || !text || !range) return;
                            // Textarea normalizes CRLF before applying selection offsets.
                            const offset = (index: number) =>
                              text.slice(0, index).replace(/\r\n/g, '\n').length;
                            preview.focus();
                            preview.setSelectionRange(offset(range.start), offset(range.end));
                          }}
                        >
                          定位正文引文{item.locations.draft.occurrences > 1 ? '（首次出现）' : ''}
                        </button>
                      )}
                      <p>
                        研究资料（版本 {item.source.source_version}）：<q>{item.evidence_quote}</q>
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {!readOnly && budgetExhausted && (
            <BudgetRetry
              key={`${detail.id}:${detail.request.tokens}:${detail.request.seconds}`}
              limits={detail.request}
              busy={busy}
              onRetry={(budget) => void control('retry', budget)}
            />
          )}
          <div className="work-row">
            {detail.state === 'Completed' &&
              detail.request.autonomy === 'L1' &&
              review?.findings && (
                <button
                  type="button"
                  onClick={() => {
                    if (!exportChapterAnalysis({ projectId, branchId }, detail))
                      setError('当前任务的分析结果不可导出。');
                  }}
                >
                  导出分析 Markdown
                </button>
              )}
            {!readOnly &&
              (actions[detail.state] ?? [])
                .filter(
                  (action) =>
                    (action !== 'retry' || !budgetExhausted) &&
                    (action !== 'resume' || detail.dispatch !== 'Scheduled'),
                )
                .map((action) =>
                  action === 'cancel' ? (
                    <ConfirmButton
                      key={`${detail.id}:cancel`}
                      label={actionLabels.cancel}
                      danger
                      disabled={busy}
                      onConfirm={() => void control('cancel')}
                    />
                  ) : (
                    <button
                      key={action}
                      type="button"
                      disabled={busy || (action === 'accept' && qualityBlocked)}
                      onClick={() => void control(action)}
                    >
                      {actionLabels[action]}
                    </button>
                  ),
                )}
            {detail.specialistRole ? (
              detail.state === 'Completed' && (
                <a href={`#/agents?workflow=${detail.id}`}>打开专业 Agent 结果</a>
              )
            ) : (
              <a
                href={`#/writing?id=${detail.chapterId}&version=${detail.chapterVersion}${detail.state === 'Completed' && result?.text ? `&workflow=${detail.id}` : ''}`}
              >
                {detail.state === 'Completed' && result?.text ? '回写作台采用建议' : '打开章节'}
              </a>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function BudgetRetry({
  limits,
  busy,
  onRetry,
}: {
  limits: { tokens: number; seconds: number };
  busy: boolean;
  onRetry: (budget: { tokens: number; seconds: number }) => void;
}) {
  const [tokens, setTokens] = useState(String(limits.tokens));
  const [seconds, setSeconds] = useState(String(limits.seconds));
  const valid =
    Number.isInteger(Number(tokens)) &&
    Number(tokens) >= limits.tokens &&
    Number(tokens) <= 262144 &&
    Number.isInteger(Number(seconds)) &&
    Number(seconds) >= limits.seconds &&
    Number(seconds) <= 600 &&
    (Number(tokens) > limits.tokens || Number(seconds) > limits.seconds);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && valid) onRetry({ tokens: Number(tokens), seconds: Number(seconds) });
      }}
    >
      <FormCard heading={<>追加任务预算</>}>
        <label>
          总 Token 上限
          <input
            disabled={busy}
            type="number"
            required
            min={limits.tokens}
            max={262144}
            step={1}
            value={tokens}
            onChange={(event) => setTokens(event.currentTarget.value)}
          />
        </label>
        <label>
          总时间上限（秒）
          <input
            disabled={busy}
            type="number"
            required
            min={limits.seconds}
            max={600}
            step={1}
            value={seconds}
            onChange={(event) => setSeconds(event.currentTarget.value)}
          />
        </label>
        <button disabled={busy || !valid}>授权追加并重试</button>
      </FormCard>
    </form>
  );
}

function SkillSource({
  projectId,
  branchId,
  skill,
  label,
}: {
  projectId: string;
  branchId: string;
  skill: NonNullable<WorkflowDetail['request']['skill']>;
  label: string;
}) {
  const [name, setName] = useState('');
  useEffect(() => {
    let active = true;
    setName('');
    void workspace('skill.read', { projectId, branchId, id: skill.id, version: skill.version })
      .then((item) => {
        if (active) setName(item.name);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectId, branchId, skill.id, skill.version]);
  return (
    <p>
      {label}：{name || skill.id} · 版本 {skill.version}
    </p>
  );
}
