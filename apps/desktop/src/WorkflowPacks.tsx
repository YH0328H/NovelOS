import { FormCard, useConfirmAction } from './ui/ConfirmPopover';
import { useEffect, useRef, useState } from 'react';
import type { WorkflowPack } from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

type Scope = { projectId: string; branchId: string };
type WorkflowGraph = WorkflowPack['graph'];
const blank = {
  name: '',
  enabled: false,
  graph: {
    context: [],
    write: ['context'],
    continuity: ['context', 'write'],
    review: ['write', 'continuity'],
  } as WorkflowGraph,
};
const analysisGraph: WorkflowGraph = { context: [], continuity: ['context'] };
const specialistGraph: WorkflowGraph = { context: [], specialist_generate: ['context'] };
function fields(pack?: WorkflowPack) {
  return pack ? { name: pack.name, enabled: pack.enabled, graph: pack.graph } : blank;
}
function toggleStep(
  graph: WorkflowGraph,
  step: 'style' | 'research',
  enabled: boolean,
): WorkflowGraph {
  if (enabled) {
    return graph.write
      ? { ...graph, [step]: ['context', 'write'], review: [...graph.review, step].sort() }
      : { ...graph, [step]: ['context'] };
  }
  return Object.fromEntries(
    Object.entries(graph)
      .filter(([id]) => id !== step)
      .map(([id, dependencies]) => [id, dependencies.filter((key) => key !== step)]),
  );
}
function reaches(
  graph: WorkflowGraph,
  start: string,
  target: string,
  visited = new Set<string>(),
): boolean {
  if (start === target) return true;
  if (visited.has(start)) return false;
  visited.add(start);
  return graph[start].some((dependency) => reaches(graph, dependency, target, visited));
}
const steps: Record<string, string> = {
  context: '编译上下文',
  write: '生成正文建议',
  continuity: '连贯性检查',
  style: '风格评审',
  research: '研究证据复核',
  review: '作者确认',
  specialist_generate: '专业 Agent 分析',
  specialist_assess: '独立复核',
};

export function WorkflowPacks({ scope, readOnly }: { scope: Scope; readOnly: boolean }) {
  const { confirmAction, renderConfirmation } = useConfirmAction();
  const [items, setItems] = useState<WorkflowPack[]>([]);
  const [after, setAfter] = useState<string | null>(null);
  const [current, setCurrent] = useState<WorkflowPack>();
  const [history, setHistory] = useState<WorkflowPack>();
  const [draft, setDraft] = useState(blank);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const retry = useRef<{ input: string; commandId: string } | undefined>(undefined);
  const dirty = JSON.stringify(draft) !== JSON.stringify(fields(current));
  const { projectId, branchId } = scope;

  useEffect(() => {
    let active = true;
    void workspace('workflowPack.list', { projectId, branchId, after: null })
      .then((batch) => {
        if (active) {
          setItems(batch);
          setAfter(batch.length === 20 ? batch.at(-1)!.id : null);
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
  }, [projectId, branchId]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  function select(pack?: WorkflowPack) {
    confirmAction(
      Boolean(dirty),
      '放弃未保存的工作流包修改？',
      () => {
        setCurrent(pack);
        setDraft(fields(pack));
        setHistory(undefined);
        setError('');
        setNotice('');
      },
      '确认放弃',
    );
  }

  function readHistory(version: number) {
    if (!current) return;
    void run(async () =>
      setHistory(await workspace('workflowPack.read', { ...scope, id: current.id, version })),
    );
  }

  async function save() {
    const input = {
      ...scope,
      id: current?.id ?? null,
      expected: current?.version ?? 0,
      name: draft.name,
      enabled: draft.enabled,
      graph: draft.graph,
    };
    const key = JSON.stringify(input);
    if (retry.current?.input !== key)
      retry.current = { input: key, commandId: crypto.randomUUID() };
    const saved = await workspace('workflowPack.save', {
      ...input,
      commandId: retry.current.commandId,
    });
    retry.current = undefined;
    setCurrent(saved);
    setDraft(fields(saved));
    setHistory(undefined);
    setNotice(`已保存版本 ${saved.version}`);
    setItems((items) =>
      items.some((item) => item.id === saved.id)
        ? items.map((item) => (item.id === saved.id ? saved : item))
        : [saved, ...items],
    );
  }

  return (
    <section aria-label="工作流包" aria-busy={busy} data-unsaved-work={dirty || undefined}>
      {renderConfirmation(busy)}
      <h2>工作流包</h2>
      {busy && <p role="status">正在读取或保存工作流包…</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="story-columns">
        <div>
          {!readOnly && (
            <button type="button" disabled={busy} onClick={() => select()}>
              新建工作流包
            </button>
          )}
          {!busy && !items.length && !error && <p>此分支没有工作流包。</p>}
          <ul className="story-records">
            {items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={item.id === current?.id}
                  disabled={busy}
                  onClick={() => select(item)}
                >
                  <span>{item.name}</span>
                  <small>
                    版本 {item.version} · {item.graph.write ? '生成草稿' : '只读分析'} ·{' '}
                    {item.enabled ? '启用' : '停用'}
                  </small>
                </button>
              </li>
            ))}
          </ul>
          {after && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const batch = await workspace('workflowPack.list', { ...scope, after });
                  setItems((items) => [
                    ...items,
                    ...batch.filter((entry) => !items.some((item) => item.id === entry.id)),
                  ]);
                  setAfter(batch.length === 20 ? batch.at(-1)!.id : null);
                })
              }
            >
              加载更多
            </button>
          )}
        </div>
        {(current || !readOnly) && (
          <div className="story-history">
            <form
              className="story-history"
              onSubmit={(event) => {
                event.preventDefault();
                if (!readOnly && dirty && draft.name.trim()) void run(save);
              }}
            >
              <FormCard heading="工作流配置">
                <label>
                  名称
                  <input
                    disabled={busy || readOnly}
                    required
                    maxLength={120}
                    value={draft.name}
                    onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
                  />
                </label>
                <label>
                  任务类型
                  <select
                    disabled={busy || readOnly}
                    value={
                      draft.graph.specialist_generate
                        ? 'specialist'
                        : draft.graph.write
                          ? 'draft'
                          : 'analysis'
                    }
                    onChange={(event) => {
                      if (event.currentTarget.value === 'specialist') {
                        setDraft({ ...draft, graph: specialistGraph });
                        return;
                      }
                      const base =
                        event.currentTarget.value === 'draft' ? blank.graph : analysisGraph;
                      const graph = (['style', 'research'] as const).reduce(
                        (result, step) =>
                          draft.graph[step] ? toggleStep(result, step, true) : result,
                        base,
                      );
                      setDraft({
                        ...draft,
                        graph: Object.fromEntries(
                          Object.entries(graph).map(([step, dependencies]) => [
                            step,
                            [
                              ...new Set([
                                ...dependencies,
                                ...(draft.graph[step] ?? []).filter(
                                  (dependency) =>
                                    dependency !== 'write' &&
                                    dependency !== 'review' &&
                                    dependency in graph,
                                ),
                              ]),
                            ].sort(),
                          ]),
                        ),
                      });
                    }}
                  >
                    <option disabled={busy || readOnly} value="draft">
                      生成草稿
                    </option>
                    <option disabled={busy || readOnly} value="analysis">
                      正文分析
                    </option>
                    <option disabled={busy || readOnly} value="specialist">
                      专业 Agent 分析
                    </option>
                  </select>
                </label>
                {draft.graph.specialist_generate ? (
                  <label>
                    <input
                      disabled={busy || readOnly}
                      type="checkbox"
                      checked={!!draft.graph.specialist_assess}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          graph: event.currentTarget.checked
                            ? {
                                ...specialistGraph,
                                specialist_assess: ['context', 'specialist_generate'],
                              }
                            : specialistGraph,
                        })
                      }
                    />{' '}
                    {steps.specialist_assess}
                  </label>
                ) : (
                  (['style', 'research'] as const).map((step) => (
                    <label key={step}>
                      <input
                        disabled={busy || readOnly}
                        type="checkbox"
                        checked={!!draft.graph[step]}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            graph: toggleStep(draft.graph, step, event.currentTarget.checked),
                          })
                        }
                      />{' '}
                      {steps[step]}
                    </label>
                  ))
                )}
                {(['continuity', 'style', 'research'] as const)
                  .filter((step) => draft.graph[step])
                  .map(
                    (step, _, active) =>
                      active.length > 1 && (
                        <FormCard heading={<>{steps[step]}的额外前置步骤</>} key={step}>
                          {active
                            .filter((key) => key !== step)
                            .map((key) => {
                              const checked = draft.graph[step].includes(key);
                              return (
                                <label key={key}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={
                                      busy ||
                                      readOnly ||
                                      (!checked && reaches(draft.graph, key, step))
                                    }
                                    onChange={(event) =>
                                      setDraft({
                                        ...draft,
                                        graph: {
                                          ...draft.graph,
                                          [step]: event.currentTarget.checked
                                            ? [...draft.graph[step], key].sort()
                                            : draft.graph[step].filter(
                                                (dependency) => dependency !== key,
                                              ),
                                        },
                                      })
                                    }
                                  />{' '}
                                  {steps[key]}
                                </label>
                              );
                            })}
                        </FormCard>
                      ),
                  )}
                <label>
                  <input
                    disabled={busy || readOnly}
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(event) =>
                      setDraft({ ...draft, enabled: event.currentTarget.checked })
                    }
                  />{' '}
                  启用新任务调用
                </label>
                {!readOnly && (
                  <button disabled={busy || readOnly || !dirty || !draft.name.trim()}>
                    保存工作流版本
                  </button>
                )}
              </FormCard>
            </form>
            <Graph graph={draft.graph} />
            {current && current.version > 1 && (
              <section aria-label="工作流历史" className="story-history">
                <button
                  type="button"
                  disabled={busy || history?.version === 1}
                  onClick={() => readHistory((history?.version ?? current.version) - 1)}
                >
                  上一个历史版本
                </button>
                {history && (
                  <>
                    <p>
                      {history.name} · 版本 {history.version} · {history.enabled ? '启用' : '停用'}
                    </p>
                    <Graph graph={history.graph} />
                    <button
                      type="button"
                      disabled={busy || history.version >= current.version - 1}
                      onClick={() => readHistory(history.version + 1)}
                    >
                      下一个历史版本
                    </button>
                    {!readOnly && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setDraft(fields(history))}
                      >
                        载入历史版本
                      </button>
                    )}
                  </>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function Graph({ graph }: { graph: WorkflowPack['graph'] }) {
  return (
    <dl>
      {Object.keys(steps)
        .filter((step) => graph[step])
        .map((step) => (
          <div key={step} className="work-row">
            <dt>{steps[step]}</dt>
            <dd>
              {graph[step].length
                ? `依赖：${graph[step].map((id) => steps[id]).join('、')}`
                : '无前置步骤'}
            </dd>
          </div>
        ))}
    </dl>
  );
}
