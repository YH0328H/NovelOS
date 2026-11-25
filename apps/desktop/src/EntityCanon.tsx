import { useEffect, useState } from 'react';
import type { CanonRevision, DesktopOperations } from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

type Source = Pick<DesktopOperations['proposal.createEntity'][0], 'projectId' | 'branchId' | 'id' | 'version' | 'revision'>;

export function EntityCanon({ source, readOnly }: { source: Source; readOnly: boolean }) {
  const { projectId, branchId, id } = source;
  const scope = { projectId, branchId, id };
  const [history, setHistory] = useState<CanonRevision[]>([]);
  const [head, setHead] = useState<number>();
  const [selected, setSelected] = useState<{ version: number; content: string }>();
  const [proposal, setProposal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  async function page(before: number | null) {
    const items = await workspace('canon.entityHistory', { ...scope, before });
    setHistory(items);
    if (before === null) setHead(items[0]?.version ?? 0);
  }

  useEffect(() => {
    let current = true;
    void workspace('canon.entityHistory', { projectId, branchId, id, before: null }).then(
      (items) => { if (current) { setHistory(items); setHead(items[0]?.version ?? 0); } },
      (cause: unknown) => { if (current) setError(explain(cause)); },
    );
    return () => { current = false; };
  }, [projectId, branchId, id]);

  return (
    <section className="story-history" aria-label="正式版本">
      <h3>正式版本</h3>
      <div className="work-row">
        <span>{head === undefined ? '尚未读取' : head ? `当前正史版本 ${head}` : '尚无正式版本'}</span>
        <button type="button" disabled={busy} onClick={() => void run(() => page(null))}>刷新</button>
        {!readOnly && (
          <button type="button" disabled={busy || head === undefined || source.revision === 0}
            onClick={() => void run(async () => {
              if (head === undefined) return;
              setProposal(await workspace('proposal.createEntity', { ...source, base: head, commandId: crypto.randomUUID() }));
            })}>
            将已保存版本建立正史提案
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {proposal && <p role="status"><a href={`#/approvals?proposal=${proposal}`}>打开新建的审批提案</a></p>}
      {!!history.length && (
        <ul className="work-list">
          {history.map((item) => (
            <li key={item.version} className="work-row">
              <button type="button" disabled={busy} onClick={() => void run(async () => {
                const content = await workspace('canon.entityRead', { ...scope, version: item.version });
                setSelected({ version: item.version, content });
              })}>版本 {item.version}</button>
              <span>{new Date(item.at).toLocaleString()}</span>
              {item.subject.restore_version !== null && <span>恢复自版本 {item.subject.restore_version}</span>}
              <a href={`#/approvals?proposal=${item.proposalId}`}>审批记录</a>
            </li>
          ))}
        </ul>
      )}
      {history.length === 20 && history.at(-1)!.version > 1 && (
        <button type="button" disabled={busy} onClick={() => void run(() => page(history.at(-1)!.version))}>更早版本</button>
      )}
      {selected && (
        <>
          <label>正史版本 {selected.version}<textarea readOnly rows={8} value={selected.content} /></label>
          {!readOnly && head !== undefined && selected.version < head && (
            <button type="button" disabled={busy} onClick={() => void run(async () => {
              setProposal(await workspace('proposal.restoreEntity', { ...scope, base: head, source: selected.version, commandId: crypto.randomUUID() }));
            })}>建立恢复提案</button>
          )}
        </>
      )}
    </section>
  );
}
