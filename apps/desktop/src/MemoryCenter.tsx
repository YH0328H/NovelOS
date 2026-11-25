import { useEffect, useState } from 'react';
import type { DesktopOperations } from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

type Entry = DesktopOperations['memory.read'][1];
type Scope = Omit<DesktopOperations['memory.read'][0], 'version'>;

export function MemoryCenter({ scope, readOnly }: { scope: Scope; readOnly: boolean }) {
  return <ProtectedVersions scope={scope} readOnly={readOnly} target="memory" />;
}

export function ProtectedVersions({
  scope,
  readOnly,
  target,
}: {
  scope: Scope;
  readOnly: boolean;
  target: 'canon' | 'memory';
}) {
  const title = target === 'canon' ? '核心正史' : '受保护记忆';
  const read = target === 'canon' ? 'canon.coreRead' : 'memory.read';
  const [head, setHead] = useState<Entry>();
  const [entry, setEntry] = useState<Entry>();
  const [draft, setDraft] = useState('');
  const [proposal, setProposal] = useState('');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { projectId, branchId } = scope;
  useEffect(() => {
    let live = true;
    void workspace(read, { projectId, branchId, version: null }).then(
      (value) => {
        if (live) {
          setHead(value);
          setEntry(value);
        }
      },
      (cause: unknown) => {
        if (live) setError(explain(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [projectId, branchId, read]);

  async function run(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  async function load(version: number | null) {
    const next = await workspace(read, { ...scope, version });
    setEntry(next);
    if (version === null) setHead(next);
  }

  return (
    <section aria-label={title} aria-busy={busy} data-unsaved-work={editing || undefined}>
      <h2>{title}</h2>
      {error && <p role="alert">{error}</p>}
      {head === null && <p>当前分支尚无已应用的{title}。</p>}
      {entry && (
        <>
          <label>
            {title}版本 {entry.version}
            <textarea readOnly rows={10} value={entry.content} />
          </label>
          <div className="work-row">
            <time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time>
            <a href={`#/approvals?proposal=${entry.proposalId}`}>审批记录</a>
            <button
              type="button"
              disabled={busy || entry.version <= 1}
              onClick={() => void run(() => load(entry.version - 1))}
            >
              上一版本
            </button>
            <button
              type="button"
              disabled={busy || entry.version >= (head?.version ?? 0)}
              onClick={() => void run(() => load(entry.version + 1))}
            >
              下一版本
            </button>
          </div>
        </>
      )}
      <div className="work-row">
        <button type="button" disabled={busy || editing} onClick={() => void run(() => load(null))}>
          读取最新版本
        </button>
        {!readOnly && !editing && (
          <button
            type="button"
            disabled={busy || head === undefined}
            onClick={() => {
              setDraft(entry?.content ?? '');
              setProposal('');
              setEditing(true);
            }}
          >
            {entry && entry.version !== head?.version ? '从此版本建立提案' : '建立提案'}
          </button>
        )}
      </div>
      {editing && (
        <form
          className="story-history"
          onSubmit={(event) => {
            event.preventDefault();
            if (readOnly || !draft.trim()) return;
            void run(async () => {
              setProposal(
                await workspace('proposal.create', {
                  ...scope,
                  target,
                  content: draft,
                  expected: head?.version ?? 0,
                  commandId: crypto.randomUUID(),
                }),
              );
              setEditing(false);
            });
          }}
        >
          <label>
            待审{title}
            <textarea
              required
              rows={10}
              value={draft}
              disabled={busy || readOnly}
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
          </label>
          <button disabled={busy || readOnly || !draft.trim() || draft === head?.content}>
            建立提案草稿
          </button>
          <button type="button" disabled={busy} onClick={() => setEditing(false)}>
            取消编辑
          </button>
        </form>
      )}
      {proposal && (
        <p role="status">
          <a href={`#/approvals?proposal=${proposal}`}>打开提案</a>
        </p>
      )}
    </section>
  );
}
