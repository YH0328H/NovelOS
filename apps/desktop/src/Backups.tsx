import { useEffect, useState } from 'react';
import type { DesktopOperations } from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

export function Backups({ canRestore, onRestore }: { canRestore: boolean; onRestore: () => void }) {
  const [items, setItems] = useState<DesktopOperations['backup.list'][1]>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void workspace('backup.list', {})
      .then((list) => {
        if (active) setItems(list);
      })
      .catch((cause: unknown) => {
        if (active) setError(explain(cause));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="backups-title">
      <h2 id="backups-title">本机作品库备份</h2>
      <div className="work-row">
        <button
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await workspace('backup.create', {});
              setItems(await workspace('backup.list', {}));
            })
          }
        >
          创建备份
        </button>
        <button
          disabled={busy}
          onClick={() => void run(async () => setItems(await workspace('backup.list', {})))}
        >
          刷新列表
        </button>
        {!canRestore && <a href="#/projects">返回作品库并关闭当前作品后恢复</a>}
      </div>
      {busy && <p role="status">正在处理本机备份…</p>}
      {error && <p role="alert">{error}</p>}
      {items?.length === 0 && !busy && <p>没有本机备份。</p>}
      <ul className="work-list">
        {items?.map(({ id, createdAt }) => (
          <li key={id}>
            <time dateTime={createdAt}>{new Date(createdAt).toLocaleString()}</time>
            <span>{id.slice(0, 8)}</span>
            <button
              disabled={busy || !canRestore}
              onClick={() => {
                if (
                  !window.confirm(
                    '从此备份恢复整个作品库？当前作品库会保留，并另外创建一份安全备份。',
                  )
                )
                  return;
                void run(async () => {
                  await workspace('backup.restore', { id, confirmed: true });
                  onRestore();
                });
              }}
            >
              恢复此备份
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
