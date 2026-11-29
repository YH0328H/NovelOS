import { useEffect, useId, useRef, useState } from 'react';
import type { Draft, Revision } from '../../../../packages/shared-types/desktop-workspace';
import { buildInlineDiffRows, summarizeLineDiff } from '../approval-diff';
import { explain, workspace } from '../workspace-api';
import { ConfirmButton } from './ConfirmPopover';
import { Clock, X } from './icons';
import { useToast } from './ToastProvider';

export type PendingConfirmation = { message: string; action: () => void };

export function InlineConfirmation({
  pending,
  onClose,
}: {
  pending?: PendingConfirmation;
  onClose: () => void;
}) {
  const confirmButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (pending) confirmButton.current?.focus();
  }, [pending]);
  if (!pending) return null;
  return (
    <div className="work-row" role="group" aria-label="确认操作">
      <span role="status">{pending.message}</span>
      <button
        type="button"
        ref={confirmButton}
        className="swiss-btn"
        onClick={() => {
          onClose();
          pending.action();
        }}
      >
        确认
      </button>
      <button type="button" className="swiss-btn" onClick={onClose}>
        取消
      </button>
    </div>
  );
}

type RewindMode = 'files' | 'conversation' | 'both';

export async function executeRewind(
  mode: RewindMode,
  restore: () => Promise<void>,
  reset?: () => void | Promise<void>,
) {
  if (mode !== 'files' && !reset) throw new Error('Conversation reset unavailable');
  if (mode !== 'conversation') await restore();
  if (mode !== 'files') await reset?.();
}

type Props = {
  open: boolean;
  onClose: () => void;
  scope?: { projectId: string; branchId: string };
  scopeLabel?: string;
  currentDraft: Draft;
  dirty: boolean;
  readOnly: boolean;
  onRestore: (older: Draft) => Promise<void>;
  onResetConversation?: () => void | Promise<void>;
};

export function RewindOverlay({
  open,
  onClose,
  scope,
  scopeLabel,
  currentDraft,
  dirty,
  readOnly,
  onRestore,
  onResetConversation,
}: Props) {
  const toast = useToast();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [history, setHistory] = useState<Revision[]>([]);
  const [selected, setSelected] = useState<Draft>();
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const restoringRef = useRef(false);
  const [error, setError] = useState('');
  const requestId = useRef(0);
  const projectId = scope?.projectId;
  const branchId = scope?.branchId;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Progressive fallback for browsers lacking <dialog closedby="any">
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    let pressedOutside = false;
    const onDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };
    const onUp = (event: PointerEvent) => {
      if (pressedOutside && isOutside(event)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  useEffect(() => {
    if (!open || !projectId || !branchId) return;
    const scope = { projectId, branchId };
    const request = ++requestId.current;
    setLoading(true);
    setError('');
    setHistory([]);
    setSelected(undefined);
    void workspace('draft.history', { ...scope, before: Number.MAX_SAFE_INTEGER })
      .then(async (items) => {
        if (request !== requestId.current) return;
        setHistory(items);
        if (items.length > 0) {
          const latest = await workspace('draft.read', { ...scope, source: items[0]!.version });
          if (request === requestId.current) setSelected(latest);
        }
      })
      .catch((cause: unknown) => {
        if (request === requestId.current) setError(explain(cause));
      })
      .finally(() => {
        if (request === requestId.current) setLoading(false);
      });
    return () => {
      requestId.current++;
    };
  }, [open, projectId, branchId]);

  async function inspectVersion(version: number) {
    if (!scope) return;
    const request = ++requestId.current;
    setLoading(true);
    setError('');
    try {
      const inspected = await workspace('draft.read', { ...scope, source: version });
      if (request === requestId.current) setSelected(inspected);
    } catch (cause) {
      if (request === requestId.current) setError(explain(cause));
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }

  const canRestore =
    !loading && !!selected && !readOnly && !dirty && selected.version < currentDraft.version;

  async function handleRestore(mode: RewindMode) {
    if (
      restoringRef.current ||
      (mode !== 'conversation' && !canRestore) ||
      (mode !== 'files' && !onResetConversation)
    )
      return;
    restoringRef.current = true;
    setRestoring(true);
    setError('');
    try {
      await executeRewind(mode, () => onRestore(selected!), onResetConversation);
      toast.push(
        mode === 'files'
          ? '已创建恢复后的正文版本。'
          : mode === 'conversation'
            ? '已重置当前辅助对话。'
            : '已创建恢复后的正文版本并重置辅助对话。',
        { tone: 'success' },
      );
      dialogRef.current?.close();
    } catch (cause) {
      setError(explain(cause));
    } finally {
      restoringRef.current = false;
      setRestoring(false);
    }
  }

  const diffRows = selected ? buildInlineDiffRows(currentDraft.content, selected.content) : [];
  const diffSummary = summarizeLineDiff(diffRows);

  return (
    <dialog
      ref={dialogRef}
      className="swiss-dialog rewind-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <header className="swiss-dialog-header">
        <div className="work-row">
          <Clock size={16} strokeWidth={1.6} aria-hidden="true" />
          <h1 id={titleId} className="swiss-dialog-title">
            Rewind · 时间旅行检查点
          </h1>
          {scopeLabel && <span className="workbench-pill">{scopeLabel}</span>}
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭时间旅行浮层"
          onClick={() => dialogRef.current?.close()}
        >
          <X size={15} strokeWidth={1.6} aria-hidden="true" />
        </button>
      </header>

      {!scope ? (
        <div className="line-diff-empty" style={{ padding: 40 }}>
          请先在左侧选择作品与分支，再查看版本检查点。
        </div>
      ) : (
        <div className="rewind-body">
          <aside className="rewind-timeline" aria-label="版本检查点时间轴">
            <div className="rewind-timeline-head">
              <span>检查点列表（{history.length}）</span>
              <span className="neural-stat-mono">当前 v{currentDraft.version}</span>
            </div>
            {loading && history.length === 0 ? (
              <p className="work-note" style={{ padding: 12 }}>
                读取时间轴中…
              </p>
            ) : history.length === 0 ? (
              <p className="work-note" style={{ padding: 12 }}>
                当前分支尚无已保存的草稿检查点。
              </p>
            ) : (
              <ul className="rewind-list">
                {history.map((entry) => {
                  const active = selected?.version === entry.version;
                  const isCurrent = entry.version === currentDraft.version;
                  return (
                    <li key={entry.version}>
                      <button
                        type="button"
                        className={`rewind-node${active ? ' is-selected' : ''}`}
                        disabled={loading || restoring}
                        onClick={() => void inspectVersion(entry.version)}
                      >
                        <span className="rewind-dot" aria-hidden="true" />
                        <span className="rewind-node-copy">
                          <strong>
                            v{entry.version}
                            {isCurrent ? ' · 最新' : ''}
                          </strong>
                          <time dateTime={entry.created_at}>
                            {new Date(entry.created_at).toLocaleString()}
                          </time>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>

          <div className="rewind-diff-pane">
            {error && <p role="alert">{error}</p>}
            <div className="work-row" style={{ flexWrap: 'wrap' }}>
              <ConfirmButton
                key={`files-${selected?.version}`}
                label="仅回滚正文"
                disabled={!canRestore || restoring}
                confirmLabel="确认新建正文版本"
                onConfirm={() => void handleRestore('files')}
              />
              <ConfirmButton
                label="仅重置对话"
                disabled={!onResetConversation || restoring}
                confirmLabel="确认重置 SideChat"
                onConfirm={() => void handleRestore('conversation')}
              />
              <ConfirmButton
                key={`both-${selected?.version}`}
                label="正文与对话联动回滚"
                disabled={!canRestore || !onResetConversation || restoring}
                confirmLabel="确认新建版本并重置 SideChat"
                onConfirm={() => void handleRestore('both')}
              />
            </div>
            {dirty && <p className="work-note">先保存当前正文，才能执行正文回滚。</p>}
            {!selected ? (
              <div className="line-diff-empty" style={{ margin: 'auto' }}>
                点击左侧任意检查点以对比与当前版本的字词差异
              </div>
            ) : (
              <>
                <div className="work-row" style={{ justifyContent: 'space-between' }}>
                  <div className="work-row">
                    <strong>
                      当前 v{currentDraft.version} → 检查点 v{selected.version}
                    </strong>
                    <span className="workbench-pill ok">+{diffSummary.added}</span>
                    <span className="workbench-pill warn">-{diffSummary.removed}</span>
                  </div>
                </div>

                <div className="line-diff-table" role="region" aria-label="时间旅行差异对比">
                  {diffRows.length === 0 ? (
                    <p className="line-diff-empty">（空内容）</p>
                  ) : (
                    diffRows.map((row, idx) => (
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
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      <footer className="swiss-dialog-footer">
        <span>时间旅行恢复始终通过新建版本执行，绝不覆盖历史检查点</span>
        <kbd className="swiss-kbd">Esc</kbd>
      </footer>
    </dialog>
  );
}
