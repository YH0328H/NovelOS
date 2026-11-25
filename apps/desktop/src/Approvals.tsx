import { useCallback, useEffect, useState } from 'react';
import type {
  DesktopOperations,
  ProposalAction,
  ProtectedProposalDetail,
  ProtectedTarget,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

type Scope = { projectId: string; branchId: string };
const actions: Record<string, readonly (ProposalAction | 'apply')[]> = {
  Draft: ['submit', 'cancel'],
  Submitted: ['review', 'cancel'],
  Reviewing: ['approve', 'reject', 'defer', 'cancel'],
  Approved: ['apply', 'cancel'],
  Deferred: ['cancel'],
};
const labels = {
  submit: '提交审批',
  review: '开始审查',
  approve: '批准',
  reject: '拒绝',
  defer: '暂缓',
  cancel: '撤销',
  apply: '执行已批准变更',
};
const states: Record<string, string> = {
  Draft: '草稿',
  Submitted: '已提交',
  Reviewing: '审查中',
  Approved: '已批准，未执行',
  Rejected: '已拒绝',
  Deferred: '已暂缓',
  Cancelled: '已撤销',
  Applied: '已执行',
  Failed: '验证失败',
  Expired: '批准已过期',
};

const targetLabels = { canon: '正史', memory: '受保护记忆', batch: '正史与受保护记忆' };
type ApprovalPage = DesktopOperations['proposal.queue'][1];

export function Approvals({ scope, readOnly = false, proposalId, queueOnly = false }: {
  scope: Scope; readOnly?: boolean; proposalId?: string; queueOnly?: boolean;
}) {
  const { projectId, branchId } = scope;
  const [queue, setQueue] = useState<'pending' | 'all'>(queueOnly ? 'pending' : 'all');
  const [page, setPage] = useState<ApprovalPage>();
  const [detail, setDetail] = useState<ProtectedProposalDetail>();
  const [target, setTarget] = useState<ProtectedTarget | 'batch'>('canon');
  const [content, setContent] = useState('');
  const [memory, setMemory] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const list = useCallback(
    (before: string | null = null) => workspace('proposal.queue', { projectId, branchId, queue, before }),
    [projectId, branchId, queue],
  );
  useEffect(() => {
    let active = true;
    void list().then(
      (items) => {
        if (active) setPage(items);
      },
      (error: unknown) => {
        if (active) setError(explain(error));
      },
    );
    return () => {
      active = false;
    };
  }, [list]);
  useEffect(() => {
    if (!proposalId) return;
    let active = true;
    setDetail(undefined);
    setError('');
    setNote('');
    void workspace('proposal.read', { projectId, branchId, proposalId }).then(
      (item) => { if (active) setDetail(item); },
      (cause: unknown) => { if (active) setError(explain(cause)); },
    );
    return () => { active = false; };
  }, [projectId, branchId, proposalId]);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (error) {
      setError(explain(error));
    } finally {
      setBusy(false);
    }
  }
  async function select(proposalId: string) {
    setDetail(await workspace('proposal.read', { ...scope, proposalId }));
    setNote('');
  }
  const state = detail?.decisions.at(-1)?.state ?? '';
  return (
    <section aria-label="审批中心">
      <h2>审批中心</h2>
      {error && <p role="alert">{error}</p>}
      {!queueOnly && !readOnly && <form
        className="work-editor"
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
            setPage(await list());
            await select(id);
          });
        }}
      >
        <label>
          受保护目标{' '}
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
            <option value="batch">正史和受保护记忆</option>
          </select>
        </label>
        <label>
          {target === 'batch' ? '正史替换为' : '替换为'}
          <textarea
            required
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
              disabled={busy || readOnly}
              value={memory}
              onChange={(event) => setMemory(event.target.value)}
            />
          </label>
        )}
        <button disabled={busy || readOnly}>建立提案草稿</button>
      </form>}
      <div className="work-row" role="group" aria-label="提案筛选">
        {(['pending', 'all'] as const).map((value) => <button key={value} type="button" disabled={busy}
          aria-pressed={queue === value} onClick={() => {
            if (queue === value) return;
            setPage(undefined); setError(''); setQueue(value);
          }}>{value === 'pending' ? '待处理' : '全部提案'}</button>)}
        <button type="button" disabled={busy} onClick={() => void run(async () => {
          setPage(await list());
          if (detail) await select(detail.proposal.id);
        })}>刷新</button>
      </div>
      <label>
        提案{' '}
        <select
          disabled={busy}
          value={detail?.proposal.id ?? ''}
          onChange={(event) => {
            const id = event.target.value;
            if (id) void run(() => select(id));
          }}
        >
          <option value="" disabled>
            {!page ? '正在读取提案' : page.items.length ? '选择提案' : '没有匹配的提案'}
          </option>
          {detail && !page?.items.some(({ id }) => id === detail.proposal.id) &&
            <option value={detail.proposal.id}>当前提案 · {states[state] ?? state}</option>}
          {page?.items.map(({ id, target, title, state, updatedAt }) => (
            <option value={id} key={id}>
              {title ?? targetLabels[target]} · {states[state] ?? state} · {new Date(updatedAt).toLocaleString()}
            </option>
          ))}
        </select>
      </label>
      {page?.next && <button type="button" disabled={busy} onClick={() => void run(async () => {
        const next = await list(page.next);
        setPage({ ...next, items: [...page.items, ...next.items] });
      })}>加载更多提案</button>}
      {detail && (
        <>
          <p role="status">
            {states[state] ?? state} · 高风险 · {detail.changes.length} 个目标
          </p>
          {detail.changes.map((change) => (
            <section key={change.id}>
              <h3>
                {change.subject ? `正史 · ${change.subject.title}` : change.target === 'canon' ? '分支正史总纲' : '受保护记忆'} · 基准版本 {change.base}
              </h3>
              {change.subject && <p>{change.subject.restore_version === null
                ? `来源：档案版本 ${change.subject.draft_version}${change.subject.manuscript_revision === null ? '' : ` · 正文版本 ${change.subject.manuscript_revision}`}`
                : `恢复正史版本 ${change.subject.restore_version}`}</p>}
              <div className="work-diff">
                <div>
                  <h3>变更前</h3>
                  <pre>{change.before_text}</pre>
                </div>
                <div>
                  <h3>变更后</h3>
                  <pre>{change.after_text}</pre>
                </div>
              </div>
            </section>
          ))}
          <details>
            <summary>变更集 SHA-256</summary>
            <pre>{detail.digest}</pre>
          </details>
          {!!actions[state]?.length && (
            <label>
              审查意见{' '}
              <input
                disabled={busy || readOnly}
                maxLength={512}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
          )}
          <div className="work-row">
            {(actions[state] ?? []).map((action) => (
              <button
                key={action}
                disabled={busy || readOnly}
                onClick={() => {
                  if (
                    (action === 'apply' || action === 'approve') &&
                    !window.confirm(`${labels[action]}？`)
                  )
                    return;
                  void run(async () => {
                    const args = {
                      ...scope,
                      commandId: crypto.randomUUID(),
                      proposalId: detail.proposal.id,
                      digest: detail.digest,
                    };
                    if (action === 'apply') await workspace('proposal.apply', args);
                    else await workspace('proposal.decide', { ...args, action, note });
                    await select(args.proposalId);
                    setPage(await list());
                  });
                }}
              >
                {labels[action]}
              </button>
            ))}
          </div>
          <ol className="work-list">
            {detail.decisions.map((item) => (
              <li key={item.sequence}>
                {states[item.state] ?? item.state} · {new Date(item.at).toLocaleString()} ·{' '}
                {item.author_id}
                {item.note && ` · ${item.note}`}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
