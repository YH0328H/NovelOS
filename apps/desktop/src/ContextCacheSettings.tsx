import { useConfirmAction } from './ui/ConfirmPopover';
import { useEffect, useState } from 'react';
import { explain, workspace } from './workspace-api';

export function ContextCacheSettings() {
  const { confirmAction, renderConfirmation } = useConfirmAction();
  const [saved, setSaved] = useState<{ version: number; capacity: number }>();
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const dirty = !!saved && input !== String(saved.capacity);
  const capacity = Number(input);
  const valid = /^\d{1,3}$/.test(input) && capacity <= 128;

  useEffect(() => {
    let active = true;
    void workspace('runtime.cacheRead', {})
      .then((value) => {
        if (active) {
          setSaved(value);
          setInput(String(value.capacity));
        }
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
  }, [refresh]);

  async function save() {
    if (!saved || !valid || !dirty || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const value = await workspace('runtime.cacheSave', { expected: saved.version, capacity });
      setSaved(value);
      setInput(String(value.capacity));
      setNotice('设置已保存。');
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="story-history"
      aria-labelledby="context-cache-title"
      aria-busy={busy}
      data-unsaved-work={dirty || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {renderConfirmation(busy)}
      <h2 id="context-cache-title">章节上下文缓存</h2>
      {saved && <p>当前状态：{saved.capacity ? `已启用 · 最多 ${saved.capacity} 条` : '已关闭'}</p>}
      <label>
        缓存条数（0 为关闭）
        <input
          type="number"
          min={0}
          max={128}
          step={1}
          value={input}
          disabled={busy || !saved}
          onChange={(event) => setInput(event.currentTarget.value)}
        />
      </label>
      <div className="work-row">
        <button disabled={busy || !dirty || !valid}>保存设置</button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            confirmAction(
              Boolean(dirty),
              '放弃未保存的缓存设置？',
              () => {
                setBusy(true);
                setError('');
                setNotice('');
                setRefresh((value) => value + 1);
              },
              '确认放弃',
            );
          }}
        >
          刷新设置
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </form>
  );
}
