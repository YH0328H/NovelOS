import { useConfirmAction } from './ui/ConfirmPopover';
import { useEffect, useState } from 'react';
import type { WorkflowBudget } from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

export function WorkflowBudgets({
  projectId,
  readOnly,
}: {
  projectId?: string;
  readOnly: boolean;
}) {
  return (
    <section aria-labelledby="workflow-budget-title">
      <h2 id="workflow-budget-title">模型预算</h2>
      <BudgetLimit title="全部作品" readOnly={readOnly} />
      {projectId ? (
        <BudgetLimit title="当前作品 · 所有分支" readOnly={readOnly} projectId={projectId} />
      ) : (
        <p className="workbench-editor-footer">
          打开作品后，可在此继续为当前作品设置独立的每日 Token 上限。
        </p>
      )}
    </section>
  );
}

function BudgetLimit({
  title,
  readOnly,
  projectId,
}: {
  title: string;
  readOnly: boolean;
  projectId?: string;
}) {
  const { confirmAction, renderConfirmation } = useConfirmAction();
  const [saved, setSaved] = useState<WorkflowBudget>();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(true);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const dirty = !!saved && value !== (saved.dailyTokens?.toString() ?? '');
  const cap = value === '' ? null : Number(value);
  const valid = cap === null || (/^\d+$/.test(value) && Number.isSafeInteger(cap));

  useEffect(() => {
    let active = true;
    const request = projectId
      ? workspace('budget.project.read', { projectId })
      : workspace('budget.global.read', {});
    void request
      .then((budget) => {
        if (!active) return;
        setSaved(budget);
        setValue(budget.dailyTokens?.toString() ?? '');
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
  }, [projectId, refresh]);

  async function save() {
    if (busy || !saved || !valid || !dirty || readOnly) return;
    setBusy(true);
    setStatus('');
    setError('');
    const changes = { expected: saved.version, dailyTokens: cap };
    try {
      const budget = projectId
        ? await workspace('budget.project.save', { projectId, ...changes })
        : await workspace('budget.global.save', changes);
      setSaved(budget);
      setValue(budget.dailyTokens?.toString() ?? '');
      setStatus('预算已保存。');
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="story-history"
      aria-busy={busy}
      data-unsaved-work={dirty || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {renderConfirmation(busy)}
      <h3>{title}</h3>
      {saved && (
        <p>
          {saved.dayUtc} UTC · 已记账 {saved.usedToday.toLocaleString('zh-CN')} Token /{' '}
          {saved.dailyTokens?.toLocaleString('zh-CN') ?? '不限'}
        </p>
      )}
      <label>
        每日 Token 上限
        <input
          inputMode="numeric"
          maxLength={16}
          value={value}
          placeholder="不限"
          disabled={busy || readOnly || !saved}
          onChange={(event) => setValue(event.currentTarget.value)}
        />
      </label>
      <div className="work-row">
        {!readOnly && <button disabled={busy || !dirty || !valid}>保存预算</button>}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            confirmAction(
              Boolean(dirty),
              '放弃未保存的预算修改？',
              () => {
                setBusy(true);
                setStatus('');
                setError('');
                setRefresh((revision) => revision + 1);
              },
              '确认放弃',
            );
          }}
        >
          刷新
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
    </form>
  );
}
