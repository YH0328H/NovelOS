export type GovernanceVisualState =
  | 'draft'
  | 'submitted'
  | 'reviewing'
  | 'approved'
  | 'applied'
  | 'rejected'
  | 'deferred'
  | 'cancelled'
  | 'error'
  | 'active';

const STAMP_META: Record<
  GovernanceVisualState,
  { glyph: string; label: string; className: string }
> = {
  draft: { glyph: '○', label: '草稿', className: 'stamp-draft' },
  submitted: { glyph: '◆', label: '已提交', className: 'stamp-pending' },
  reviewing: { glyph: '◆', label: '审查中', className: 'stamp-pending' },
  approved: { glyph: '◇', label: '已批准 · 待应用', className: 'stamp-approved' },
  applied: { glyph: '▣', label: '已应用正史', className: 'stamp-applied' },
  rejected: { glyph: '▲', label: '已拒绝', className: 'stamp-error' },
  deferred: { glyph: '◇', label: '已暂缓', className: 'stamp-muted' },
  cancelled: { glyph: '×', label: '已撤销', className: 'stamp-muted' },
  error: { glyph: '▲', label: '冲突 / 失败', className: 'stamp-error' },
  active: { glyph: '●', label: '运行中', className: 'stamp-active' },
};

export function proposalStateToStamp(state: string): GovernanceVisualState {
  switch (state) {
    case 'Draft':
      return 'draft';
    case 'Submitted':
      return 'submitted';
    case 'Reviewing':
      return 'reviewing';
    case 'Approved':
      return 'approved';
    case 'Applied':
      return 'applied';
    case 'Rejected':
      return 'rejected';
    case 'Deferred':
      return 'deferred';
    case 'Cancelled':
      return 'cancelled';
    case 'Failed':
    case 'Expired':
      return 'error';
    default:
      return 'draft';
  }
}

export function StatusStamp({ state, label }: { state: GovernanceVisualState; label?: string }) {
  const meta = STAMP_META[state];
  return (
    <span className={`status-stamp ${meta.className}`}>
      <span className="status-stamp-glyph" aria-hidden="true">
        {meta.glyph}
      </span>
      <span>{label ?? meta.label}</span>
    </span>
  );
}
