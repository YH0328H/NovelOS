import { useCallback, useEffect, useState } from 'react';
import type {
  DesktopOperations,
  ProposalAction,
  ProtectedProposalDetail,
  ProtectedTarget,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';
import { buildInlineDiffRows, summarizeLineDiff } from './approval-diff';
import { isEditableTarget, isImeComposing } from './ui/commands';
import { ConfirmButton } from './ui/ConfirmPopover';
import { CheckCircle2, FileDiff, Plus, RefreshCw, ShieldAlert, ShieldCheck } from './ui/icons';
import { proposalStateToStamp, StatusStamp } from './ui/StatusStamp';
import { storyKindLabels } from './workspace-navigation';

function InlineDiffView({ beforeText, afterText }: { beforeText: string; afterText: string }) {
  const rows = buildInlineDiffRows(beforeText, afterText);
  const summary = summarizeLineDiff(rows);
  return (
    <div className="line-diff-box">
      <div className="work-row">
        <span className="workbench-pill ok">+{summary.added} 行新增</span>
        <span className="workbench-pill warn">-{summary.removed} 行删除</span>
        <span className="workbench-pill">{summary.unchanged} 行未变</span>
      </div>
      <div className="line-diff-table" role="region" aria-label="段落与字词级变更对比">
        {rows.length === 0 ? (
          <p className="line-diff-empty">（空内容）</p>
        ) : (
          rows.map((row, index) => (
            <div className={`line-diff-row diff-${row.kind}`} key={index}>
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
          ))
        )}
      </div>
      <details>
        <summary className="work-note" style={{ cursor: 'pointer' }}>
          查看变更前后完整原文
        </summary>
        <div className="work-diff">
          <div>
            <h4>变更前</h4>
            <pre>{beforeText || '（无）'}</pre>
          </div>
          <div>
            <h4>变更后</h4>
            <pre>{afterText || '（无）'}</pre>
          </div>
        </div>
      </details>
    </div>
  );
}

type Scope = { projectId: string; branchId: string };
const actions: Record<string, readonly (ProposalAction | 'apply')[]> = {
  Draft: ['submit', 'cancel'],
  Submitted: ['review', 'cancel'],
  Reviewing: ['approve', 'reject', 'defer', 'cancel'],
  Approved: ['apply', 'cancel'],
  Deferred: ['cancel'],
};
const labels: Record<ProposalAction | 'apply', string> = {
  submit: '提交审批',
  review: '开始审查',
  approve: '批准（A · 尚未写入）',
  reject: '拒绝 (R)',
  defer: '暂缓 (D)',
  cancel: '撤销',
  apply: '执行正式提交（Shift+A · Apply）',
};
const states: Record<string, string> = {
  Draft: '草稿',
  Submitted: '已提交',
  Reviewing: '审查中',
  Approved: '已批准 · 未写入',
  Rejected: '已拒绝',
  Deferred: '已暂缓',
  Cancelled: '已撤销',
  Applied: '已应用正史',
  Failed: '验证失败',
  Expired: '批准已过期',
};

const targetLabels = { canon: '正史', memory: '受保护记忆', batch: '正史与受保护记忆' };
type ApprovalPage = DesktopOperations['proposal.queue'][1];

export function Approvals({
  scope,
  readOnly = false,
  proposalId,
  queueOnly = false,
}: {
  scope: Scope;
  readOnly?: boolean;
  proposalId?: string;
  queueOnly?: boolean;
}) {
  const { projectId, branchId } = scope;
  const [queue, setQueue] = useState<'pending' | 'all'>(queueOnly ? 'pending' : 'all');
  const [page, setPage] = useState<ApprovalPage>();
  const [detail, setDetail] = useState<ProtectedProposalDetail>();
  const [composerOpen, setComposerOpen] = useState(false);
  const [target, setTarget] = useState<ProtectedTarget | 'batch'>('canon');
  const [content, setContent] = useState('');
  const [memory, setMemory] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const list = useCallback(
    (before: string | null = null) =>
      workspace('proposal.queue', { projectId, branchId, queue, before }),
    [projectId, branchId, queue],
  );

  const select = useCallback(
    async (id: string) => {
      setDetail(await workspace('proposal.read', { projectId, branchId, proposalId: id }));
      setNote('');
    },
    [projectId, branchId],
  );

  const run = useCallback(
    async (work: () => Promise<void>) => {
      if (busy) return;
      setBusy(true);
      setError('');
      try {
        await work();
      } catch (err) {
        setError(explain(err));
      } finally {
        setBusy(false);
      }
    },
    [busy],
  );

  useEffect(() => {
    let active = true;
    void list().then(
      (items) => {
        if (!active) return;
        setPage(items);
        if (!proposalId && items.items.length > 0) {
          setDetail((current) => {
            if (current) return current;
            void workspace('proposal.read', {
              projectId,
              branchId,
              proposalId: items.items[0]!.id,
            }).then(
              (first) => {
                if (active) setDetail(first);
              },
              () => {},
            );
            return current;
          });
        }
      },
      (err: unknown) => {
        if (active) setError(explain(err));
      },
    );
    return () => {
      active = false;
    };
  }, [list, proposalId, projectId, branchId]);

  useEffect(() => {
    if (!proposalId) return;
    let active = true;
    setDetail(undefined);
    setError('');
    setNote('');
    void workspace('proposal.read', { projectId, branchId, proposalId }).then(
      (item) => {
        if (active) setDetail(item);
      },
      (cause: unknown) => {
        if (active) setError(explain(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [projectId, branchId, proposalId]);

  const state = detail?.decisions.at(-1)?.state ?? '';
  const [shortcutConfirmation, setShortcutConfirmation] = useState<{
    proposalId: string;
    action: 'approve' | 'apply';
  }>();

  useEffect(() => {
    setShortcutConfirmation(undefined);
  }, [detail?.proposal.id, state]);

  const triggerAction = useCallback(
    (action: ProposalAction | 'apply') => {
      if (!detail || busy || readOnly) return;
      const allowed = actions[state] ?? [];
      if (!allowed.includes(action)) return;
      void run(async () => {
        const args = {
          projectId,
          branchId,
          commandId: crypto.randomUUID(),
          proposalId: detail.proposal.id,
          digest: detail.digest,
        };
        if (action === 'apply') await workspace('proposal.apply', args);
        else await workspace('proposal.decide', { ...args, action, note });
        await select(args.proposalId);
        setPage(await list());
      });
    },
    [detail, busy, readOnly, state, run, projectId, branchId, note, select, list],
  );

  // Keyboard review workflow (J/K navigate queue, A approve, Shift+A apply, R reject, D defer)
  useEffect(() => {
    const items = page?.items ?? [];
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        isImeComposing(event) ||
        isEditableTarget(event.target) ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) {
        return;
      }
      const key = event.key;
      if ((key === 'j' || key === 'k') && items.length > 0) {
        event.preventDefault();
        const currentIdx = items.findIndex((item) => item.id === detail?.proposal.id);
        const nextIdx =
          key === 'j'
            ? Math.min(items.length - 1, currentIdx + 1)
            : Math.max(0, currentIdx <= 0 ? 0 : currentIdx - 1);
        const nextItem = items[nextIdx];
        if (nextItem && nextItem.id !== detail?.proposal.id) {
          void run(() => select(nextItem.id));
        }
        return;
      }
      if (!detail || readOnly) return;
      if (key === 'A' && event.shiftKey && state === 'Approved') {
        event.preventDefault();
        setShortcutConfirmation({ proposalId: detail.proposal.id, action: 'apply' });
      } else if (key === 'a' && !event.shiftKey && state === 'Reviewing') {
        event.preventDefault();
        setShortcutConfirmation({ proposalId: detail.proposal.id, action: 'approve' });
      } else if (key === 'r' && !event.shiftKey && state === 'Reviewing') {
        event.preventDefault();
        triggerAction('reject');
      } else if (key === 'd' && !event.shiftKey && state === 'Reviewing') {
        event.preventDefault();
        triggerAction('defer');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [page, detail, readOnly, state, run, select, triggerAction]);

  return (
    <section aria-label="审批中心">
      {error && <p role="alert">{error}</p>}

      {!queueOnly && !readOnly && composerOpen && (
        <form
          className="glass-surface-card work-editor"
          style={{ marginBlockEnd: 14 }}
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const args = { ...scope, commandId: crypto.randomUUID() };
              const id =
                target === 'batch'
                  ? await workspace('proposal.createBatch', { ...args, canon: content, memory })
                  : await workspace('proposal.create', { ...args, target, content });
              setContent('');
              setMemory('');
              setComposerOpen(false);
              setPage(await list());
              await select(id);
            });
          }}
        >
          <div className="work-row" style={{ justifyContent: 'space-between' }}>
            <strong>新建受保护变更提案草稿</strong>
            <button type="button" onClick={() => setComposerOpen(false)}>
              取消
            </button>
          </div>
          <label>
            受保护目标
            <select
              disabled={busy || readOnly}
              value={target}
              onChange={(event) => {
                const value = event.target.value;
                if (value === 'batch' || value === 'canon' || value === 'memory') setTarget(value);
              }}
            >
              <option value="canon">正史</option>
              <option value="memory">受保护记忆</option>
              <option value="batch">正史与受保护记忆（高影响批处理）</option>
            </select>
          </label>
          <label>
            {target === 'batch' ? '正史替换为' : '替换为'}
            <textarea
              required
              rows={4}
              disabled={busy || readOnly}
              value={content}
              onChange={(event) => setContent(event.target.value)}
            />
          </label>
          {target === 'batch' && (
            <label>
              受保护记忆替换为
              <textarea
                required
                rows={4}
                disabled={busy || readOnly}
                value={memory}
                onChange={(event) => setMemory(event.target.value)}
              />
            </label>
          )}
          <div className="work-row">
            <button className="btn-primary" disabled={busy || readOnly}>
              建立提案草稿
            </button>
          </div>
        </form>
      )}

      {/* Master-Detail Governance Workbench */}
      <div className="approvals-shell">
        <aside className="approvals-queue-pane" aria-label="提案队列">
          <div className="approvals-queue-header">
            <div className="work-row" style={{ justifyContent: 'space-between' }}>
              <div className="spatial-segmented" role="group" aria-label="提案筛选">
                {(['pending', 'all'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    disabled={busy}
                    aria-pressed={queue === value}
                    onClick={() => {
                      if (queue === value) return;
                      setPage(undefined);
                      setError('');
                      setQueue(value);
                    }}
                  >
                    {value === 'pending' ? '待处理' : '全部'}
                  </button>
                ))}
              </div>
              <div className="work-row">
                <button
                  type="button"
                  className="icon-btn"
                  disabled={busy}
                  aria-label="刷新队列"
                  title="刷新提案队列"
                  onClick={() =>
                    void run(async () => {
                      setPage(await list());
                      if (detail) await select(detail.proposal.id);
                    })
                  }
                >
                  <RefreshCw size={13} strokeWidth={1.6} aria-hidden="true" />
                </button>
                {!queueOnly && !readOnly && (
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy}
                    onClick={() => setComposerOpen((v) => !v)}
                  >
                    <Plus size={13} strokeWidth={1.6} aria-hidden="true" />
                    <span>新建</span>
                  </button>
                )}
              </div>
            </div>
            <div className="work-note" style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>{page ? `${page.items.length} 条提案` : '读取队列中…'}</span>
              <span>J / K 切换</span>
            </div>
          </div>

          <ul className="approvals-queue-list" role="listbox" aria-label="提案列表">
            {!page ? (
              <li className="line-diff-empty">正在读取提案…</li>
            ) : page.items.length === 0 ? (
              <li className="line-diff-empty">当前筛选下没有提案</li>
            ) : (
              page.items.map((item) => {
                const selected = detail?.proposal.id === item.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`approvals-queue-item${selected ? ' is-selected' : ''}`}
                      aria-current={selected ? 'true' : undefined}
                      disabled={busy}
                      onClick={() => void run(() => select(item.id))}
                    >
                      <span className="approvals-queue-item-title">
                        {item.title ?? targetLabels[item.target]}
                      </span>
                      <span className="approvals-queue-item-meta">
                        <StatusStamp
                          state={proposalStateToStamp(item.state)}
                          label={states[item.state] ?? item.state}
                        />
                        <time dateTime={item.updatedAt}>
                          {new Date(item.updatedAt).toLocaleDateString()}
                        </time>
                      </span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          {page?.next && (
            <div style={{ padding: 8, borderBlockStart: '1px solid var(--border-subtle)' }}>
              <button
                type="button"
                style={{ inlineSize: '100%' }}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const next = await list(page.next);
                    setPage({ ...next, items: [...page.items, ...next.items] });
                  })
                }
              >
                加载更多提案
              </button>
            </div>
          )}
        </aside>

        <div className="approvals-detail-pane" aria-label="提案审阅台">
          {!detail ? (
            <div
              className="line-diff-empty"
              style={{ margin: 'auto', display: 'grid', placeItems: 'center', gap: 8 }}
            >
              <ShieldCheck size={24} strokeWidth={1.4} aria-hidden="true" />
              <p style={{ margin: 0 }}>从左侧选择一条提案以审阅字词级变更并执行作者决策</p>
              <span className="work-note">高影响受保护变更禁止批量审批，每条须独立核验</span>
            </div>
          ) : (
            <>
              <header className="approvals-detail-header">
                <div className="work-row">
                  <StatusStamp state={proposalStateToStamp(state)} label={states[state] ?? state} />
                  <span className="workbench-pill">
                    <ShieldAlert size={12} strokeWidth={1.6} aria-hidden="true" />
                    高影响受保护变更 · {detail.changes.length} 个目标（禁批审）
                  </span>
                </div>
                <span className="neural-stat-mono">ID: {detail.proposal.id.slice(0, 8)}</span>
              </header>

              <div className="approvals-detail-body">
                {state === 'Approved' && (
                  <div className="approval-apply-callout" role="status">
                    <strong>◇ 已批准，尚未写入正史（Approved ≠ Applied）</strong>
                    <p>
                      按 ADR-001
                      原则，批准仅记录审查结论，尚未修改任何正史或受保护记忆。请确认下方字词级差异后，点击「执行正式提交（Shift+A）」完成事务应用。
                    </p>
                  </div>
                )}

                {state === 'Applied' && (
                  <div
                    className="work-row"
                    style={{
                      padding: '10px 12px',
                      borderRadius: 6,
                      border: '1px solid var(--status-applied)',
                      background: 'var(--status-applied-soft)',
                      color: 'var(--status-applied)',
                      fontSize: 12.5,
                    }}
                    role="status"
                  >
                    <CheckCircle2 size={15} strokeWidth={1.6} aria-hidden="true" />
                    <span>▣ 该提案已由 Project State Manager 原子应用并生成正式版本。</span>
                  </div>
                )}

                {detail.changes.map((change) => (
                  <section key={change.id} className="story-history">
                    <div
                      className="work-row"
                      style={{ justifyContent: 'space-between', marginBlockEnd: 8 }}
                    >
                      <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>
                        <FileDiff
                          size={14}
                          strokeWidth={1.6}
                          style={{ display: 'inline', verticalAlign: '-2px', marginInlineEnd: 6 }}
                          aria-hidden="true"
                        />
                        {change.subject
                          ? `正史 · ${storyKindLabels[change.subject.kind]}「${change.subject.title}」`
                          : change.target === 'canon'
                            ? '分支正史总纲'
                            : '受保护记忆'}
                      </h3>
                      <span className="neural-stat-mono">基准版本 v{change.base}</span>
                    </div>
                    {change.subject && (
                      <p className="work-note" style={{ margin: '0 0 10px' }}>
                        {change.subject.restore_version === null
                          ? `证据来源：档案版本 v${change.subject.draft_version}${change.subject.manuscript_revision === null ? '' : ` · 正文版本 v${change.subject.manuscript_revision}`}`
                          : `操作类型：恢复正史历史版本 v${change.subject.restore_version}`}
                      </p>
                    )}
                    <InlineDiffView beforeText={change.before_text} afterText={change.after_text} />
                  </section>
                ))}

                <details className="story-history">
                  <summary className="work-note" style={{ cursor: 'pointer' }}>
                    变更集校验摘要（SHA-256）与审批审计轨迹（{detail.decisions.length} 条）
                  </summary>
                  <div style={{ marginBlockStart: 10, display: 'grid', gap: 10 }}>
                    <code
                      className="neural-stat-mono"
                      style={{
                        wordBreak: 'break-all',
                        padding: 8,
                        background: 'var(--surface-canvas)',
                        borderRadius: 4,
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      {detail.digest}
                    </code>
                    <ol className="work-list">
                      {detail.decisions.map((item) => (
                        <li key={item.sequence}>
                          <StatusStamp
                            state={proposalStateToStamp(item.state)}
                            label={states[item.state] ?? item.state}
                          />
                          <time dateTime={item.at}>{new Date(item.at).toLocaleString()}</time>
                          <span className="neural-stat-mono">{item.author_id}</span>
                          {item.note && <span>{item.note}</span>}
                        </li>
                      ))}
                    </ol>
                  </div>
                </details>
              </div>

              {!!actions[state]?.length && (
                <footer className="approvals-action-bar">
                  <label className="work-row" style={{ inlineSize: '100%' }}>
                    <span className="work-note">审查备注</span>
                    <input
                      style={{ flex: '1 1 240px' }}
                      placeholder="可选：记录批准、拒绝或暂缓理由（最多 512 字）"
                      disabled={busy || readOnly}
                      maxLength={512}
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                    />
                  </label>
                  <div className="work-row">
                    {shortcutConfirmation?.proposalId === detail.proposal.id &&
                      (actions[state] ?? []).includes(shortcutConfirmation.action) && (
                        <div
                          className="confirm-inline-group"
                          role="group"
                          aria-label="确认审批操作"
                        >
                          <span role="status">{labels[shortcutConfirmation.action]}？</span>
                          <button
                            type="button"
                            disabled={busy || readOnly}
                            onClick={() => {
                              setShortcutConfirmation(undefined);
                              triggerAction(shortcutConfirmation.action);
                            }}
                          >
                            确认执行
                          </button>
                          <button type="button" onClick={() => setShortcutConfirmation(undefined)}>
                            取消
                          </button>
                        </div>
                      )}
                    {(actions[state] ?? []).map((action) =>
                      action === 'apply' || action === 'approve' ? (
                        <ConfirmButton
                          key={`${detail.proposal.id}:${action}`}
                          label={labels[action]}
                          className="btn-apply-primary"
                          disabled={busy || readOnly}
                          onConfirm={() => triggerAction(action)}
                        />
                      ) : (
                        <button
                          key={action}
                          type="button"
                          className={
                            action === 'reject' || action === 'cancel' ? 'btn-danger' : undefined
                          }
                          disabled={busy || readOnly}
                          onClick={() => triggerAction(action)}
                        >
                          {labels[action]}
                        </button>
                      ),
                    )}
                  </div>
                </footer>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
