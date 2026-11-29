import { useEffect, useMemo, useRef, useState } from 'react';
import type { DesktopOperations } from '../../../../packages/shared-types/desktop-workspace';
import { explain, useWorkspaceStream, workspace } from '../workspace-api';
import { ArtifactCanvas, type ChatArtifact } from './ArtifactCanvas';
import { ConfirmButton } from './ConfirmPopover';
import {
  ChatModeControl,
  ComposerContextChips,
  ComposerContextPicker,
  explainComposerError,
  DirectorReview,
  handleChatModeKey,
  PlanHistory,
  StreamingAssistant,
  type ChatMode,
  useComposerContext,
  useDirectorReview,
} from './DirectorHomeChat';
import { Bot, Check, FileText, Layers, Plus, Sparkles } from './icons';
import { InlineApprovalCard } from './InlineApprovalCard';
import { useToast } from './ToastProvider';

type BuiltinAgent = DesktopOperations['chat.agents'][1][number];
type ThreadSummary = DesktopOperations['chat.threadList'][1][number];
type ThreadDetail = DesktopOperations['chat.threadRead'][1];

type Props = {
  scope?: { projectId: string; branchId: string };
  scopeLabel?: string;
  readOnly?: boolean;
};

const PERM_LABELS: Record<string, string> = {
  readCanon: '读正史',
  writeDraft: '写草稿',
  proposeCanon: '提正史提案',
  useTools: '调用工具',
  autoCompact: '自动压缩',
};

export function AgentChatWorkbench({ scope, scopeLabel, readOnly = false }: Props) {
  const toast = useToast();
  const [agents, setAgents] = useState<BuiltinAgent[]>([]);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ThreadDetail | null>(null);

  const [input, setInput] = useState('');
  const [mode, setMode] = useState<ChatMode>('plan');
  const writable = mode === 'act' && !readOnly;
  const [sending, setSending] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [forkingSeq, setForkingSeq] = useState<number>();
  const [error, setError] = useState('');

  const [showCheckpoints, setShowCheckpoints] = useState(false);
  const [editingCpId, setEditingCpId] = useState<string | null>(null);
  const [editingCpText, setEditingCpText] = useState('');

  const [canvasOpen, setCanvasOpen] = useState(true);
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const { preview, run } = useWorkspaceStream();
  const scopeKey = scope ? `${scope.projectId}/${scope.branchId}` : undefined;
  const target = `${scopeKey}/${activeThreadId}`;
  const context = useComposerContext(scope, target);
  const currentTarget = useRef(target);
  const { history, review, record, planningBrief } = useDirectorReview(
    scopeKey ? target : undefined,
  );
  const toggleMode = () => setMode((current) => (current === 'plan' ? 'act' : 'plan'));
  const visiblePreview =
    preview?.scopeKey === scopeKey && preview?.threadId === (activeThreadId ?? undefined)
      ? preview
      : null;

  useEffect(() => {
    currentTarget.current = target;
  }, [target]);

  useEffect(() => {
    if (visiblePreview && transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  }, [visiblePreview?.text, visiblePreview?.experts.length]);

  // Load built-in agent roster immediately (visible even before creating a project)
  useEffect(() => {
    let alive = true;
    void workspace('chat.agents', {})
      .then((list) => {
        if (alive) setAgents(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // Load threads for current branch scope
  useEffect(() => {
    if (!scope) {
      setThreads([]);
      setActiveThreadId(null);
      setDetail(null);
      return;
    }
    let alive = true;
    setError('');
    void workspace('chat.threadList', scope)
      .then(async (list) => {
        if (!alive) return;
        setThreads(list);
        if (list.length > 0) {
          setActiveThreadId(list[0].id);
          const loaded = await workspace('chat.threadRead', { ...scope, threadId: list[0].id });
          if (alive) setDetail(loaded);
        } else {
          setActiveThreadId(null);
          setDetail(null);
        }
      })
      .catch((cause) => {
        if (alive) setError(explain(cause));
      });
    return () => {
      alive = false;
    };
  }, [scope?.projectId, scope?.branchId]);

  async function openThread(threadId: string) {
    if (!scope) return;
    setActiveThreadId(threadId);
    setError('');
    try {
      const loaded = await workspace('chat.threadRead', { ...scope, threadId });
      setDetail(loaded);
    } catch (cause) {
      setError(explain(cause));
    }
  }

  async function forkThread(upToSeq: number) {
    if (
      !scope ||
      !writable ||
      !activeThreadId ||
      detail?.thread.id !== activeThreadId ||
      forkingSeq !== undefined
    )
      return;
    setForkingSeq(upToSeq);
    setError('');
    try {
      const fork = await workspace('chat.threadFork', {
        ...scope,
        threadId: activeThreadId,
        upToSeq,
      });
      if (currentTarget.current !== target) return;
      const [list, loaded] = await Promise.all([
        workspace('chat.threadList', scope),
        workspace('chat.threadRead', { ...scope, threadId: fork.id }),
      ]);
      if (currentTarget.current !== target) return;
      setThreads(list);
      setDetail(loaded);
      setActiveThreadId(fork.id);
      setActiveArtifactId(null);
      setEditingCpId(null);
      setInput('');
      toast.push(`已从第 #${upToSeq} 轮创建独立分支，原线程不受影响`, { tone: 'success' });
      inputRef.current?.focus();
    } catch (cause) {
      if (currentTarget.current === target) setError(explain(cause));
    } finally {
      setForkingSeq(undefined);
    }
  }

  async function startThreadWithAgent(agent: BuiltinAgent) {
    if (!scope || !writable) {
      toast.push('请先在左侧选择或创建一个作品，再开启对话线程', { tone: 'info' });
      return;
    }
    setError('');
    try {
      const created = await workspace('chat.threadCreate', {
        ...scope,
        title: `${agent.name} · ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`,
        agentRole: agent.id,
        permissions: agent.defaultPermissions,
      });
      setThreads((prev) => [created, ...prev]);
      await openThread(created.id);
      toast.push(`已开启与「${agent.name}」的新线程`, { tone: 'success' });
      inputRef.current?.focus();
    } catch (cause) {
      setError(explain(cause));
    }
  }

  async function deleteThread(threadId: string) {
    if (!scope || !writable) return;
    try {
      await workspace('chat.threadDelete', { ...scope, threadId });
      const remaining = threads.filter((t) => t.id !== threadId);
      setThreads(remaining);
      if (activeThreadId === threadId) {
        if (remaining.length > 0) {
          await openThread(remaining[0].id);
        } else {
          setActiveThreadId(null);
          setDetail(null);
        }
      }
      toast.push('已删除对话线程', { tone: 'info' });
    } catch (cause) {
      setError(explain(cause));
    }
  }

  async function triggerCompact() {
    if (!scope || !activeThreadId || compacting || !writable) return;
    setCompacting(true);
    setError('');
    try {
      const updated = await workspace('chat.compact', {
        ...scope,
        threadId: activeThreadId,
        keepRecent: 4,
      });
      setDetail(updated);
      setThreads((prev) => prev.map((t) => (t.id === updated.thread.id ? updated.thread : t)));
      toast.push('已完成上下文动态压缩并生成检查点', { tone: 'success' });
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setCompacting(false);
    }
  }

  async function previewPlan(planning: boolean) {
    if (!scope || sending || (planning ? mode !== 'plan' : !writable)) return;
    const text = input.trim();
    const brief = text || (!planning ? history.at(-1)?.input || '' : '');
    if (!brief && (!activeThreadId || !detail?.turns.length)) return;
    setSending(true);
    setError('');
    try {
      const turns = detail?.thread.id === activeThreadId ? detail?.turns : undefined;
      const attachedBrief = await context.attach(planningBrief(brief), 7800, turns);
      if (currentTarget.current !== target) return;
      const result = await run('director.dispatch', {
        ...scope,
        brief: attachedBrief.content,
        threadId: attachedBrief.hasReferences ? undefined : (activeThreadId ?? undefined),
      });
      if (currentTarget.current !== target) return;
      record(target, result, planning ? text : undefined);
      context.clear();
      if (planning) setInput('');
    } catch (cause) {
      if (currentTarget.current === target) setError(explainComposerError(cause));
    } finally {
      setSending(false);
    }
  }

  async function send() {
    if (!scope || !input.trim() || sending) return;
    if (mode === 'plan') {
      await previewPlan(true);
      return;
    }
    if (!activeThreadId || !writable) return;
    const text = input.trim();
    if (text === '/compact') {
      setInput('');
      await triggerCompact();
      return;
    }
    setSending(true);
    setError('');
    setInput('');
    try {
      const { content } = await context.attach(text);
      if (currentTarget.current !== target) return;
      const updated = await run('chat.send', {
        ...scope,
        threadId: activeThreadId,
        content,
      });
      if (currentTarget.current !== target) return;
      setDetail(updated);
      context.clear();
      setThreads((prev) => prev.map((t) => (t.id === updated.thread.id ? updated.thread : t)));
      const lastTurn = updated.turns[updated.turns.length - 1];
      if (lastTurn && lastTurn.artifacts.length > 0) {
        setActiveArtifactId(lastTurn.artifacts[lastTurn.artifacts.length - 1].id);
        setCanvasOpen(true);
      }
    } catch (cause) {
      if (currentTarget.current !== target) return;
      setInput(text);
      setError(explainComposerError(cause));
    } finally {
      setSending(false);
    }
  }

  async function saveCheckpointEdit(cpId: string) {
    if (!scope || !activeThreadId || !editingCpText.trim() || !writable) return;
    try {
      const updated = await workspace('chat.checkpointEdit', {
        ...scope,
        threadId: activeThreadId,
        checkpointId: cpId,
        summary: editingCpText.trim(),
      });
      setDetail(updated);
      setEditingCpId(null);
      toast.push('已保存检查点摘要修改', { tone: 'success' });
    } catch (cause) {
      setError(explain(cause));
    }
  }

  async function handleApproval(
    turnId: string,
    decision: 'approve' | 'edit' | 'reject' | 'respond',
    note: string,
    editedText?: string,
  ) {
    if (!scope || !activeThreadId || !writable) return;
    try {
      const updated = await workspace('chat.approveAction', {
        ...scope,
        threadId: activeThreadId,
        turnId,
        decision,
        note,
        ...(editedText ? { editedText } : {}),
      });
      setDetail(updated);
      toast.push('已记录作者审批决策', { tone: 'success' });
    } catch (cause) {
      setError(explain(cause));
    }
  }

  const allArtifacts: ChatArtifact[] = useMemo(() => {
    if (!detail) return [];
    return detail.turns.flatMap((t) => t.artifacts);
  }, [detail]);

  const activeAgent = agents.find((a) => a.id === detail?.thread.agentRole);
  const ratio = detail
    ? Math.min(
        100,
        Math.round((detail.thread.lastTokens / Math.max(1, detail.thread.contextLimit)) * 100),
      )
    : 0;

  return (
    <div className="agent-workbench-root">
      {/* Built-in Agent Roster Wall — always visible */}
      <section className="agent-roster-strip" aria-label="内置专家 Agent 阵容">
        <div className="agent-roster-head">
          <div>
            <h3>内置专家 Agent 团队（{agents.length}）</h3>
            <span className="work-note">
              点击任意专家立即开启独立并行对话线程，各线程权限边界与上下文独立隔离。
            </span>
          </div>
          {scopeLabel && <span className="workbench-pill">{scopeLabel}</span>}
        </div>
        <div className="agent-roster-grid">
          {agents.map((agent) => (
            <div key={agent.id} className="agent-roster-card">
              <div className="agent-roster-card-top">
                <Bot size={15} strokeWidth={1.7} aria-hidden="true" />
                <strong>{agent.name}</strong>
              </div>
              <p className="work-note">{agent.tagline}</p>
              <div className="agent-perm-chips">
                {Object.entries(agent.defaultPermissions)
                  .filter(([, on]) => on)
                  .map(([k]) => (
                    <span key={k} className="theme-tag-chip">
                      {PERM_LABELS[k] ?? k}
                    </span>
                  ))}
              </div>
              <button
                type="button"
                className="swiss-btn is-primary"
                disabled={!scope || !writable}
                onClick={() => void startThreadWithAgent(agent)}
              >
                <Plus size={12} strokeWidth={2} aria-hidden="true" />
                <span>开启对话</span>
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Main 3-Pane Chat Workbench */}
      {!scope ? (
        <div className="channel-editor-card">
          <p className="work-note" style={{ margin: 0 }}>
            请先在左侧「作品库」创建或选择一个作品与分支，即可与上述 6
            位内置专家开启并行多轮长对话。
          </p>
        </div>
      ) : (
        <div
          className={`chat-workbench-grid${canvasOpen && allArtifacts.length > 0 ? ' has-canvas' : ''}`}
        >
          {/* Left: Parallel Threads */}
          <aside className="chat-threads-pane" aria-label="并行对话线程">
            <div className="channel-sidebar-head">
              <h4>对话线程（{threads.length}）</h4>
            </div>
            <div className="channel-list">
              {threads.length === 0 ? (
                <p className="work-note">点击上方任意内置 Agent 开启第一个长对话线程。</p>
              ) : (
                threads.map((t) => (
                  <div
                    key={t.id}
                    className={`channel-list-item${activeThreadId === t.id ? ' is-selected' : ''}`}
                    style={{ justifyContent: 'space-between' }}
                  >
                    <button
                      type="button"
                      className="thread-select-btn"
                      onClick={() => void openThread(t.id)}
                    >
                      <strong>{t.title}</strong>
                      <span>
                        {t.agentRole} · {t.lastTokens.toLocaleString()} tok
                      </span>
                    </button>
                    {writable && (
                      <ConfirmButton
                        label="删"
                        confirmLabel="确认"
                        danger
                        className="icon-btn"
                        onConfirm={() => void deleteThread(t.id)}
                      />
                    )}
                  </div>
                ))
              )}
            </div>
          </aside>

          {/* Center: Multi-turn Conversation + Compaction Bar */}
          <section className="chat-stream-pane" aria-label="多轮长对话工作区">
            {detail ? (
              <>
                <header className="chat-stream-head">
                  <div>
                    <strong>{detail.thread.title}</strong>
                    <span className="work-note" style={{ marginLeft: 8 }}>
                      {activeAgent?.name ?? detail.thread.agentRole}
                    </span>
                  </div>
                  <div className="chat-telemetry-row">
                    <span
                      className={`watermark-pill${ratio >= 85 ? ' is-high' : ratio >= 70 ? ' is-warn' : ''}`}
                      title="当前上下文 Token 水位"
                    >
                      水位 {ratio}% ({detail.thread.lastTokens.toLocaleString()} /{' '}
                      {Math.round(detail.thread.contextLimit / 1000)}K)
                    </span>
                    {(detail.thread.cacheReadTokens > 0 || detail.thread.cacheWriteTokens > 0) && (
                      <span className="watermark-pill" title="累计 Prompt Cache 命中统计">
                        Cache 读 {detail.thread.cacheReadTokens.toLocaleString()} · 写{' '}
                        {detail.thread.cacheWriteTokens.toLocaleString()}
                      </span>
                    )}
                    <button
                      type="button"
                      className="swiss-btn"
                      disabled={compacting || !writable}
                      onClick={() => void triggerCompact()}
                      title="手动触发 Tier 3 动态压缩（或在输入框输入 /compact）"
                    >
                      <Layers size={12} strokeWidth={1.8} aria-hidden="true" />
                      <span>{compacting ? '压缩中…' : '/compact'}</span>
                    </button>
                    {detail.checkpoints.length > 0 && (
                      <button
                        type="button"
                        className="swiss-btn"
                        onClick={() => setShowCheckpoints((v) => !v)}
                      >
                        检查点 ({detail.checkpoints.length})
                      </button>
                    )}
                    {allArtifacts.length > 0 && !canvasOpen && (
                      <button
                        type="button"
                        className="swiss-btn"
                        onClick={() => setCanvasOpen(true)}
                      >
                        <FileText size={12} strokeWidth={1.8} aria-hidden="true" />
                        <span>画布 ({allArtifacts.length})</span>
                      </button>
                    )}
                  </div>
                </header>

                {showCheckpoints && detail.checkpoints.length > 0 && (
                  <div className="checkpoint-drawer" aria-label="压缩检查点列表">
                    {detail.checkpoints.map((cp) => (
                      <div key={cp.id} className="checkpoint-item">
                        <div className="work-row" style={{ justifyContent: 'space-between' }}>
                          <strong>
                            {cp.tier} · 覆盖 {cp.coveredTurnCount} 轮 · 省 {cp.savedTokens} tokens
                          </strong>
                          {editingCpId !== cp.id && (
                            <button
                              type="button"
                              className="swiss-btn"
                              disabled={!writable}
                              onClick={() => {
                                setEditingCpId(cp.id);
                                setEditingCpText(cp.summary);
                              }}
                            >
                              编辑摘要
                            </button>
                          )}
                        </div>
                        {writable && editingCpId === cp.id ? (
                          <div className="hitl-form">
                            <textarea
                              rows={5}
                              value={editingCpText}
                              onChange={(e) => setEditingCpText(e.target.value)}
                            />
                            <div className="work-row">
                              <button
                                type="button"
                                className="swiss-btn is-primary"
                                onClick={() => void saveCheckpointEdit(cp.id)}
                              >
                                保存检查点
                              </button>
                              <button
                                type="button"
                                className="swiss-btn"
                                onClick={() => setEditingCpId(null)}
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        ) : (
                          <pre className="checkpoint-summary">{cp.summary}</pre>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {error && <p role="alert">{error}</p>}

                <div className="chat-turns-list" ref={transcriptRef}>
                  {detail.turns.length === 0 ? (
                    <p className="work-note">
                      直接输入你的创作指令、剧情讨论或审稿要求；输入 <code>/compact</code>{' '}
                      可随时手动压缩长对话上下文。
                    </p>
                  ) : (
                    detail.turns.map((turn) => (
                      <article
                        key={turn.id}
                        className={`chat-turn is-${turn.role}${turn.compactedIntoId ? ' is-compacted' : ''}`}
                      >
                        <div className="chat-turn-meta">
                          <strong>
                            {turn.role === 'user' ? '作者' : (activeAgent?.name ?? 'AI 专家')}
                          </strong>
                          <span>
                            #{turn.seq} · {turn.tokenCount} tok
                            {turn.compactedIntoId ? ' · 已压入检查点' : ''}
                          </span>
                          <button
                            type="button"
                            className="swiss-btn"
                            style={{ marginInlineStart: 'auto' }}
                            disabled={
                              !writable ||
                              sending ||
                              compacting ||
                              forkingSeq !== undefined ||
                              detail.thread.id !== activeThreadId
                            }
                            title={
                              mode === 'plan' && !readOnly
                                ? '切换到 Act 模式后可创建分叉'
                                : undefined
                            }
                            aria-label={`从第 #${turn.seq} 轮分叉`}
                            onClick={() => void forkThread(turn.seq)}
                          >
                            {forkingSeq === turn.seq ? '正在分叉…' : '从此处分叉'}
                          </button>
                        </div>

                        {turn.steps.length > 0 && (
                          <div className="turn-steps-box">
                            {turn.steps.map((st, idx) => (
                              <div key={idx} className="turn-step-row">
                                <Check size={11} strokeWidth={2.2} aria-hidden="true" />
                                <span>{st.title}</span>
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="chat-turn-content">{turn.content}</div>

                        {turn.artifacts.length > 0 && (
                          <div className="turn-artifact-chips">
                            {turn.artifacts.map((art) => (
                              <button
                                key={art.id}
                                type="button"
                                className="swiss-btn"
                                onClick={() => {
                                  setActiveArtifactId(art.id);
                                  setCanvasOpen(true);
                                }}
                              >
                                <FileText size={12} strokeWidth={1.7} aria-hidden="true" />
                                <span>在画布查看：{art.title}</span>
                              </button>
                            ))}
                          </div>
                        )}

                        {writable && turn.approval && (
                          <InlineApprovalCard
                            approval={turn.approval}
                            busy={sending}
                            onDecide={(decision, note, editedText) =>
                              void handleApproval(turn.id, decision, note, editedText)
                            }
                          />
                        )}
                      </article>
                    ))
                  )}
                  <PlanHistory history={history} />
                  {visiblePreview && (
                    <StreamingAssistant
                      preview={visiblePreview}
                      name={activeAgent?.name ?? 'AI 专家'}
                    />
                  )}
                </div>
              </>
            ) : (
              <div className="chat-turns-list" ref={transcriptRef}>
                {error && <p role="alert">{error}</p>}
                <PlanHistory history={history} />
                {visiblePreview && (
                  <StreamingAssistant preview={visiblePreview} name="总导演规划" />
                )}
                {!history.length && !visiblePreview && (
                  <p className="work-note">可直接预览规划，或切换至 Act 后开启专家线程。</p>
                )}
              </div>
            )}
            {review && (
              <DirectorReview
                key={review.id}
                result={review.result}
                scope={scope}
                mode={mode}
                disabled={sending || readOnly}
              />
            )}
            <footer className="chat-composer">
              <ComposerContextChips context={context} disabled={sending} />
              <textarea
                ref={inputRef}
                rows={3}
                disabled={sending || (mode === 'act' && readOnly)}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (handleChatModeKey(event, toggleMode)) return;
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault();
                    void send();
                  }
                }}
                placeholder={
                  mode === 'plan'
                    ? '输入规划问题（Ctrl+Enter 发送）…'
                    : '向专家发送消息（Ctrl+Enter 发送；/compact 压缩）…'
                }
              />
              <ComposerContextPicker
                key={target}
                scope={scope}
                input={input}
                context={context}
                disabled={sending || (mode === 'act' && readOnly)}
              />
              <div className="chat-composer-bar">
                <ChatModeControl mode={mode} setMode={setMode} disabled={sending} />
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="swiss-btn is-primary"
                    disabled={
                      sending || !input.trim() || (mode === 'act' && (!writable || !activeThreadId))
                    }
                    onClick={() => void send()}
                  >
                    <Sparkles size={13} strokeWidth={1.8} aria-hidden="true" />
                    <span>{sending ? '正在生成…' : mode === 'plan' ? '讨论与预览' : '发送'}</span>
                  </button>
                  {mode === 'act' && (
                    <button
                      type="button"
                      className="swiss-btn"
                      disabled={
                        sending ||
                        !writable ||
                        (!input.trim() && !history.length && !detail?.turns.length)
                      }
                      onClick={() => void previewPlan(false)}
                    >
                      交给各专家自动填表
                    </button>
                  )}
                </div>
              </div>
            </footer>
          </section>

          {/* Right: Artifacts Canvas */}
          {canvasOpen && allArtifacts.length > 0 && (
            <ArtifactCanvas
              artifacts={allArtifacts}
              activeId={activeArtifactId}
              onSelect={setActiveArtifactId}
              onClose={() => setCanvasOpen(false)}
              onAnnotate={(promptText) => {
                setInput(promptText);
                inputRef.current?.focus();
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
