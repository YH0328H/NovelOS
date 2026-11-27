import { useState } from 'react';
import type { DesktopOperations } from '../../../../packages/shared-types/desktop-workspace';
import { Check, ShieldCheck, X } from './icons';

type Approval = NonNullable<DesktopOperations['chat.threadRead'][1]['turns'][number]['approval']>;

type Props = {
  approval: Approval;
  busy?: boolean;
  onDecide: (
    decision: 'approve' | 'edit' | 'reject' | 'respond',
    note: string,
    editedText?: string,
  ) => void;
};

const STATUS_LABELS: Record<Approval['status'], string> = {
  pending: '待作者审批',
  approve: '已批准',
  edit: '已修改并放行',
  reject: '已退回',
  respond: '已补充回复',
};

/** 4-state HITL approval card embedded directly in the conversation stream. */
export function InlineApprovalCard({ approval, busy = false, onDecide }: Props) {
  const [mode, setMode] = useState<'idle' | 'edit' | 'reject' | 'respond'>('idle');
  const [note, setNote] = useState(approval.note || '');
  const [editedText, setEditedText] = useState(approval.proposedText);

  const resolved = approval.status !== 'pending';

  return (
    <div className={`hitl-card is-${approval.status}`} role="region" aria-label={approval.title}>
      <div className="hitl-card-head">
        <span className="hitl-card-title">
          <ShieldCheck size={14} strokeWidth={1.8} aria-hidden="true" />
          <strong>{approval.title}</strong>
        </span>
        <span className="hitl-status-badge">{STATUS_LABELS[approval.status]}</span>
      </div>
      <p className="work-note" style={{ margin: 0 }}>
        {approval.summary}
      </p>

      {resolved ? (
        <div className="hitl-resolved-note">
          {approval.note && <span>作者批注：{approval.note}</span>}
        </div>
      ) : mode === 'idle' ? (
        <div className="hitl-actions">
          <button
            type="button"
            className="swiss-btn is-primary"
            disabled={busy}
            onClick={() => onDecide('approve', '')}
          >
            <Check size={13} strokeWidth={2} aria-hidden="true" />
            <span>Approve 批准</span>
          </button>
          <button
            type="button"
            className="swiss-btn"
            disabled={busy}
            onClick={() => setMode('edit')}
          >
            Edit 微调放行
          </button>
          <button
            type="button"
            className="swiss-btn"
            disabled={busy}
            onClick={() => setMode('respond')}
          >
            Respond 补充说明
          </button>
          <button
            type="button"
            className="swiss-btn is-danger"
            disabled={busy}
            onClick={() => setMode('reject')}
          >
            <X size={13} strokeWidth={2} aria-hidden="true" />
            <span>Reject 退回</span>
          </button>
        </div>
      ) : (
        <div className="hitl-form">
          {mode === 'edit' && (
            <textarea
              rows={4}
              value={editedText}
              onChange={(e) => setEditedText(e.target.value)}
              placeholder="直接微调建议文本后再放行…"
            />
          )}
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={
              mode === 'reject'
                ? '填写退回理由，Agent 将据此重新思考…'
                : mode === 'respond'
                  ? '补充上下文或约束条件…'
                  : '可选：记录本次微调说明…'
            }
          />
          <div className="hitl-actions">
            <button
              type="button"
              className="swiss-btn is-primary"
              disabled={busy}
              onClick={() => {
                onDecide(mode, note, mode === 'edit' ? editedText : undefined);
                setMode('idle');
              }}
            >
              提交决策
            </button>
            <button
              type="button"
              className="swiss-btn"
              disabled={busy}
              onClick={() => setMode('idle')}
            >
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
