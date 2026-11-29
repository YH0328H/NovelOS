import { FormCard, useConfirmAction } from './ui/ConfirmPopover';
import { useEffect, useRef, useState } from 'react';
import { Approvals } from './Approvals';
import type {
  CommandBranchOverview,
  DesktopOperations,
  PreviewRun,
  RestrictionLevel,
  WorkflowRestrictions,
} from '../../../packages/shared-types/desktop-workspace';
import { RuntimePerformancePanel } from './RuntimePerformance';
import { Activity, ShieldAlert, ShieldCheck, SlidersHorizontal } from './ui/icons';
import { WorkflowBudgets } from './WorkflowBudgets';
import { explain, workspace } from './workspace-api';
import { WorkflowRuns, workflowPermissionLabel } from './WorkflowRuns';

const kindLabel: Record<PreviewRun['kind'], string> = {
  writer: '章节草稿生成',
  intents: '蓝图意图分析',
  directions: '创作方向建议',
  continuity: '章节连贯性检查',
  'agent:world': '世界架构建议',
  'agent:character': '人物建议',
  'agent:story': '剧情架构建议',
  'agent:impact': '影响分析',
  'agent:memory': '记忆更新建议',
};
const statusLabel: Record<PreviewRun['status'], string> = {
  running: '运行中',
  failed: '失败',
  succeeded: '已完成预览',
  cancelling: '已请求取消，等待模型调用结束',
  cancelled: '已取消',
};
const capabilityLabel = (step: string) =>
  kindLabel[step as PreviewRun['kind']] ?? workflowPermissionLabel(step);

export function CommandOverview({
  busy,
  onOpen,
}: {
  busy: boolean;
  onOpen: (projectId: string, branchId: string, approvals?: boolean) => void;
}) {
  const [rows, setRows] = useState<CommandBranchOverview[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let closed = false;
    let timer: number | undefined;
    async function refresh() {
      try {
        const current = await workspace('runtime.overview', {});
        if (!closed) {
          setRows(current);
          setError('');
        }
      } catch (cause) {
        if (!closed) setError(explain(cause));
      } finally {
        if (!closed) timer = window.setTimeout(() => void refresh(), 4000);
      }
    }
    void refresh();
    return () => {
      closed = true;
      window.clearTimeout(timer);
    };
  }, []);
  const totalRunning = rows?.reduce((sum, r) => sum + r.running + r.queued, 0) ?? 0;
  const totalApprovals = rows?.reduce((sum, r) => sum + r.approvals + r.reviewing, 0) ?? 0;
  const totalAttention = rows?.reduce((sum, r) => sum + r.attention, 0) ?? 0;

  return (
    <section
      aria-labelledby="command-overview-title"
      className="glass-surface-card"
      style={{ display: 'grid', gap: 14 }}
    >
      <div className="work-row" style={{ justifyContent: 'space-between' }}>
        <div className="work-row">
          <Activity size={16} strokeWidth={1.6} aria-hidden="true" />
          <h2 id="command-overview-title" style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
            运行总览
          </h2>
        </div>
        <span className="neural-stat-mono">{rows ? `${rows.length} 个分支` : '同步中…'}</span>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <span className="kpi-label">运行中 / 排队</span>
          <strong className="kpi-value">{totalRunning}</strong>
          <span className="work-note">当前活跃模型与工作流任务</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">待作者确认 / 审批</span>
          <strong
            className="kpi-value"
            style={totalApprovals > 0 ? { color: 'var(--status-pending)' } : undefined}
          >
            {totalApprovals}
          </strong>
          <span className="work-note">受保护变更须经作者明确决策</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">需关注异常</span>
          <strong
            className="kpi-value"
            style={totalAttention > 0 ? { color: 'var(--status-error)' } : undefined}
          >
            {totalAttention}
          </strong>
          <span className="work-note">失败、超预算或阻塞中的任务</span>
        </div>
      </div>

      {error ? <p role="alert">{error}</p> : !rows ? <p role="status">正在读取作品状态…</p> : null}
      {!error && rows?.length === 0 && <p className="work-note">暂无作品分支。</p>}
      {!error && rows && rows.length > 0 && (
        <ul className="work-list">
          {rows.map((row) => (
            <li key={row.branchId} style={{ justifyContent: 'space-between' }}>
              <div className="work-row">
                <strong>
                  {row.projectName} / {row.branchName}
                </strong>
                {row.archived && <span className="workbench-pill">只读</span>}
                <span className="neural-stat-mono">
                  运行 {row.running} · 排队 {row.queued} · 待确认 {row.reviewing} · 需处理{' '}
                  {row.attention}
                </span>
              </div>
              <div className="work-row">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onOpen(row.projectId, row.branchId)}
                >
                  打开任务
                </button>
                <button
                  type="button"
                  className={row.approvals > 0 ? 'btn-primary' : undefined}
                  disabled={busy}
                  onClick={() => onOpen(row.projectId, row.branchId, true)}
                >
                  <ShieldCheck size={13} strokeWidth={1.6} aria-hidden="true" />
                  <span>审批 ({row.approvals})</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function CommandCenter({
  scope,
  readOnly,
  workflowId,
}: {
  scope: { projectId: string; branchId: string };
  readOnly: boolean;
  workflowId?: string;
}) {
  const { confirmAction, renderConfirmation } = useConfirmAction();
  const [diagnosticMode, setDiagnosticMode] = useState(false);
  const [view, setView] = useState<
    'tasks' | 'agents' | 'capabilities' | 'contexts' | 'performance' | 'budgets' | 'approvals'
  >('tasks');
  const [focusedRun, setFocusedRun] = useState<string>();
  const selectedRun = focusedRun ?? workflowId;
  const content = useRef<HTMLElement>(null);
  function openView(next: typeof view) {
    if (next === view) return;

    confirmAction(
      Boolean(content.current?.querySelector('[data-unsaved-work="true"]')),
      '放弃未保存的预算修改？',
      () => {
        setView(next);
      },
      '确认放弃',
    );
  }
  const scopeKey = `${scope.projectId}:${scope.branchId}`;
  const authorViews: readonly [typeof view, string][] = [
    ['tasks', '任务与工作流'],
    ['budgets', '预算与限额'],
    ['approvals', '审批与应用'],
  ];
  const advancedViews: readonly [typeof view, string][] = [
    ...authorViews,
    ['agents', '模型与 Agent'],
    ['capabilities', '能力与权限矩阵'],
    ['contexts', 'CIE 上下文'],
    ['performance', '成本与质量'],
  ];
  const visibleViews = diagnosticMode ? advancedViews : authorViews;

  return (
    <section
      ref={content}
      id="branch-command"
      aria-label="指挥中心"
      className="glass-surface-card"
      style={{ display: 'grid', gap: 14 }}
    >
      {renderConfirmation()}
      <div
        className="work-row"
        style={{
          justifyContent: 'space-between',
          paddingBlockEnd: 10,
          borderBlockEnd: '1px solid var(--border-subtle)',
        }}
      >
        <div className="spatial-segmented" role="group" aria-label="分支视图">
          {visibleViews.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              onClick={() => openView(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="spatial-segmented" role="group" aria-label="诊断视图模式">
          <button
            type="button"
            aria-pressed={!diagnosticMode}
            onClick={() => {
              setDiagnosticMode(false);
              if (!authorViews.some(([k]) => k === view)) openView('tasks');
            }}
          >
            普通作者模式
          </button>
          <button
            type="button"
            aria-pressed={diagnosticMode}
            onClick={() => setDiagnosticMode(true)}
          >
            <SlidersHorizontal size={12} strokeWidth={1.6} aria-hidden="true" />
            <span>高级诊断模式</span>
          </button>
        </div>
      </div>

      {!diagnosticMode && (
        <p className="work-note" style={{ margin: 0 }}>
          <ShieldAlert
            size={13}
            strokeWidth={1.6}
            style={{ display: 'inline', verticalAlign: '-2px', marginInlineEnd: 5 }}
            aria-hidden="true"
          />
          普通作者模式聚焦任务运行、预算余额与待审批变更；如需查看 CIE Manifest、模型日志或本机 MCP
          连接器，请切换右上角「高级诊断模式」。
        </p>
      )}
      {view === 'tasks' && (
        <WorkflowRuns
          key={`${scopeKey}:${selectedRun ?? 'runs'}`}
          {...scope}
          initial={selectedRun}
          readOnly={readOnly}
        />
      )}
      {view === 'agents' && (
        <div key={scopeKey}>
          <PreviewMonitor scope={scope} readOnly={readOnly} />
          <PreviewHistory scope={scope} />
          <ModelCallHistory scope={scope} />
          <ConnectorHistory scope={scope} />
        </div>
      )}
      {view === 'capabilities' && (
        <CapabilityCatalog key={scopeKey} scope={scope} readOnly={readOnly} />
      )}
      {view === 'contexts' && (
        <ContextMonitor
          key={scopeKey}
          scope={scope}
          onOpen={(id) => {
            setFocusedRun(id);
            openView('tasks');
          }}
        />
      )}
      {view === 'performance' && (
        <RuntimePerformancePanel
          key={scopeKey}
          scope={scope}
          onContexts={() => openView('contexts')}
        />
      )}
      {view === 'budgets' && (
        <WorkflowBudgets key={scope.projectId} projectId={scope.projectId} readOnly={readOnly} />
      )}
      {view === 'approvals' && (
        <Approvals key={scopeKey} scope={scope} readOnly={readOnly} queueOnly />
      )}
    </section>
  );
}

const levelNames: Record<RestrictionLevel, string> = {
  author: '作者全部作品',
  project: '当前作品',
  branch: '当前分支',
};

function ConnectorHistory({ scope }: { scope: DesktopOperations['connector.history'][0] }) {
  const [records, setRecords] = useState<DesktopOperations['connector.history'][1]>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const { projectId, branchId } = scope;
  useEffect(() => {
    let open = true;
    void workspace('connector.history', { projectId, branchId })
      .then((value) => {
        if (open) {
          setRecords(value);
          setError('');
        }
      })
      .catch((cause: unknown) => {
        if (open) setError(explain(cause));
      });
    return () => {
      open = false;
    };
  }, [projectId, branchId, refresh]);
  const states = {
    Completed: '已完成',
    ToolError: '工具报告错误',
    Changed: '声明变更，未执行',
    Uncertain: '结果未确认',
  };
  return (
    <section aria-label="本机工具调用" aria-busy={!records && !error}>
      <div className="work-row">
        <h2>本机工具调用</h2>
        <button type="button" onClick={() => setRefresh((value) => value + 1)}>
          刷新记录
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {records?.length === 0 && <p>此分支暂无调用记录。</p>}
      {!!records?.length && (
        <ul className="work-list">
          {records.map((record) => (
            <li key={record.id}>
              <strong>{record.name}</strong>
              <span>{states[record.state]}</span>
              <time dateTime={record.started_at}>
                {new Date(record.started_at).toLocaleString()}
              </time>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
const levels = Object.keys(levelNames) as RestrictionLevel[];

function CapabilityCatalog({
  scope,
  readOnly,
}: {
  scope: DesktopOperations['runtime.capabilities'][0];
  readOnly: boolean;
}) {
  const [items, setItems] = useState<DesktopOperations['runtime.capabilities'][1]>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const { projectId, branchId } = scope;
  useEffect(() => {
    let active = true;
    void workspace('runtime.capabilities', { projectId, branchId })
      .then((result) => {
        if (active) setItems(result);
      })
      .catch((cause: unknown) => {
        if (active) setError(explain(cause));
      });
    return () => {
      active = false;
    };
  }, [projectId, branchId, refresh]);
  const permission = {
    analysis: '只读分析',
    draft_generation: '仅生成草稿建议',
    author_confirmation: '作者确认',
  };
  return (
    <section aria-labelledby="capability-catalog-title" aria-busy={!items && !error}>
      <div className="work-row">
        <h2 id="capability-catalog-title">工作流与预览能力</h2>
        <button
          type="button"
          disabled={!items && !error}
          onClick={() => {
            setItems(undefined);
            setError('');
            setRefresh((value) => value + 1);
          }}
        >
          刷新
        </button>
        <a href="#/extensions">打开扩展中心</a>
      </div>
      {error ? <p role="alert">{error}</p> : !items && <p role="status">正在读取已注册能力…</p>}
      {items && (
        <div
          className="runtime-table"
          role="region"
          tabIndex={0}
          aria-labelledby="capability-catalog-title"
        >
          <table>
            <thead>
              <tr>
                <th scope="col">能力</th>
                <th scope="col">执行者</th>
                <th scope="col">权限</th>
                <th scope="col">运行方式</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <th scope="row">
                    {capabilityLabel(item.step)}
                    <small>
                      {item.id} · v{item.version}
                    </small>
                  </th>
                  <td>{item.agent}</td>
                  <td>{permission[item.permission]}</td>
                  <td>{item.requiresAuthor ? '人工' : item.usesModel ? '模型' : '本地处理'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {items && (
        <RestrictionsEditor
          scope={scope}
          items={items.filter((item) => item.usesModel || item.restrictable)}
          readOnly={readOnly}
        />
      )}
    </section>
  );
}

function RestrictionsEditor({
  scope,
  items,
  readOnly,
}: {
  scope: DesktopOperations['runtime.capabilities'][0];
  items: DesktopOperations['runtime.capabilities'][1];
  readOnly: boolean;
}) {
  const { confirmAction, renderConfirmation } = useConfirmAction();
  const [rules, setRules] = useState<WorkflowRestrictions>();
  const [level, setLevel] = useState<RestrictionLevel>('branch');
  const [draft, setDraft] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const { projectId, branchId } = scope;
  useEffect(() => {
    let active = true;
    void workspace('workflow.restrictionsRead', { projectId, branchId })
      .then((value) => {
        if (active) {
          setRules(value);
          setLevel('branch');
          setDraft(value.branch.denied);
        }
      })
      .catch((cause: unknown) => {
        if (active) setError(explain(cause));
      });
    return () => {
      active = false;
    };
  }, [projectId, branchId, refresh]);
  const dirty = rules && JSON.stringify(draft) !== JSON.stringify(rules[level].denied);
  async function save() {
    if (!rules || !dirty || busy || readOnly) return;
    setBusy(true);
    setError('');
    try {
      const value = await workspace('workflow.restrictionsSave', {
        ...scope,
        level,
        expected: rules[level].version,
        denied: draft,
      });
      setRules(value);
      setDraft(value[level].denied);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      data-unsaved-work={dirty || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {renderConfirmation(busy)}
      <h3>模型能力权限</h3>
      {error && <p role="alert">{error}</p>}
      {!rules && !error && <p role="status">正在读取权限…</p>}
      <button
        type="button"
        disabled={busy || (!rules && !error)}
        onClick={() => {
          confirmAction(
            Boolean(dirty),
            '放弃未保存的权限修改？',
            () => {
              setRules(undefined);
              setError('');
              setRefresh((value) => value + 1);
            },
            '确认放弃',
          );
        }}
      >
        刷新权限
      </button>
      {rules && (
        <>
          <label>
            设置层级{' '}
            <select
              value={level}
              disabled={busy}
              onChange={(event) => {
                const next = event.currentTarget.value as RestrictionLevel;
                confirmAction(
                  Boolean(dirty),
                  '放弃未保存的权限修改？',
                  () => {
                    setLevel(next);
                    setDraft(rules[next].denied);
                    setError('');
                  },
                  '确认放弃',
                );
              }}
            >
              {levels.map((key) => (
                <option key={key} value={key}>
                  {levelNames[key]}
                </option>
              ))}
            </select>
          </label>
          <FormCard heading={<>在{levelNames[level]}禁用</>}>
            {items.map((item) => {
              const blocked = levels.filter((key) =>
                (key === level ? draft : rules[key].denied).includes(item.id),
              );
              return (
                <label key={item.id} className="work-row">
                  <input
                    disabled={readOnly || busy}
                    type="checkbox"
                    checked={draft.includes(item.id)}
                    onChange={(event) =>
                      setDraft(
                        event.currentTarget.checked
                          ? [...draft, item.id].sort()
                          : draft.filter((id) => id !== item.id),
                      )
                    }
                  />
                  {capabilityLabel(item.step)} ·{' '}
                  {blocked.length
                    ? `禁用：${blocked.map((key) => levelNames[key]).join('、')}`
                    : '未受限'}
                </label>
              );
            })}
          </FormCard>
          {!readOnly && <button disabled={!dirty || busy}>保存权限</button>}
        </>
      )}
    </form>
  );
}

function ContextMonitor({
  scope,
  onOpen,
}: {
  scope: Omit<DesktopOperations['runtime.contexts'][0], 'before'>;
  onOpen: (id: string) => void;
}) {
  type Page = DesktopOperations['runtime.contexts'][1];
  const [data, setData] = useState<Page>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [request, setRequest] = useState<{ before: string | null }>({ before: null });
  const { projectId, branchId } = scope;
  useEffect(() => {
    let live = true;
    void workspace('runtime.contexts', { projectId, branchId, before: request.before })
      .then((page) => {
        if (live)
          setData((previous) => ({
            ...page,
            items: request.before ? [...(previous?.items ?? []), ...page.items] : page.items,
          }));
      })
      .catch((cause: unknown) => {
        if (live) setError(explain(cause));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [projectId, branchId, request]);
  const showPage = (before: string | null) => {
    setBusy(true);
    setError('');
    setRequest({ before });
  };
  return (
    <section aria-labelledby="context-monitor-title" aria-busy={busy}>
      <div className="work-row">
        <h2 id="context-monitor-title">章节工作流上下文</h2>
        <button type="button" disabled={busy} onClick={() => showPage(null)}>
          刷新
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">正在读取上下文记录…</p>}
      {data && (
        <>
          <p>
            {data.cache.capacity === 0
              ? '上下文缓存已关闭'
              : `本次运行缓存：命中 ${data.cache.hits} · 未命中 ${data.cache.misses} · 跳过 ${data.cache.bypasses} · 当前分支 ${data.cache.entries} 条`}
          </p>
          {!data.items.length && <p>当前分支暂无已编译的工作流上下文。</p>}
          {!!data.items.length && (
            <div className="runtime-table" role="region" tabIndex={0} aria-label="上下文记录">
              <table>
                <caption>已编译的任务上下文</caption>
                <thead>
                  <tr>
                    <th scope="col">章节</th>
                    <th scope="col">预算用量</th>
                    <th scope="col">来源</th>
                    <th scope="col">版本冲突</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((entry) => (
                    <tr key={entry.runId}>
                      <th scope="row">
                        {entry.chapterTitle || '章节'} · 版本 {entry.chapterVersion}
                        <small>
                          <time dateTime={entry.compiledAt}>
                            {new Date(entry.compiledAt).toLocaleString()}
                          </time>
                        </small>
                      </th>
                      <td>
                        {entry.bytesUsed.toLocaleString()} / {entry.byteBudget.toLocaleString()}{' '}
                        字节
                      </td>
                      <td>
                        纳入 {entry.included} · 因预算排除 {entry.omitted}
                        {entry.withheldFacts !== null && (
                          <small>因视角隔离 {entry.withheldFacts}</small>
                        )}
                      </td>
                      <td>{entry.conflicts}</td>
                      <td>
                        <button type="button" onClick={() => onOpen(entry.runId)}>
                          查看任务
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.next && (
            <button type="button" disabled={busy} onClick={() => showPage(data.next)}>
              加载更早记录
            </button>
          )}
        </>
      )}
    </section>
  );
}

const callStatus: Record<
  DesktopOperations['runtime.modelCalls'][1]['items'][number]['status'],
  string
> = {
  Succeeded: '模型已返回',
  Failed: '调用失败',
  Unconfirmed: '未记录最终结果',
};

type PreviewHistoryScope = { projectId: string; branchId: string };

function PreviewHistory({ scope }: { scope: PreviewHistoryScope }) {
  type Page = DesktopOperations['runtime.previewHistory'][1];
  const { projectId, branchId } = scope;
  const [history, setHistory] = useState<Page>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string>();
  const [request, setRequest] = useState<{ before: string | null }>({ before: null });

  useEffect(() => {
    let live = true;
    void workspace('runtime.previewHistory', { projectId, branchId, before: request.before })
      .then((page) => {
        if (live)
          setHistory((previous) => ({
            ...page,
            items: request.before ? [...(previous?.items ?? []), ...page.items] : page.items,
          }));
      })
      .catch((cause: unknown) => {
        if (live) setError(explain(cause));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [projectId, branchId, request]);

  function load(before: string | null) {
    setError('');
    setBusy(true);
    if (!before) setSelected(undefined);
    setRequest({ before });
  }

  return (
    <section aria-labelledby="preview-history-title" aria-busy={busy}>
      <h2 id="preview-history-title">预览任务历史</h2>
      <button type="button" disabled={busy} onClick={() => load(null)}>
        刷新任务历史
      </button>
      {busy && <p role="status">正在读取任务历史…</p>}
      {error && <p role="alert">{error}</p>}
      {history?.items.length === 0 && <p>此分支暂无公开预览任务记录。</p>}
      {!!history?.items.length && (
        <ul className="work-list">
          {history.items.map((run) => (
            <li key={run.id}>
              <strong>{kindLabel[run.kind]}</strong>
              <span>
                {run.status === 'interrupted' ? '已中断，未记录结束状态' : statusLabel[run.status]}
              </span>
              <time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString()}</time>
              {run.finishedAt && (
                <span>
                  结束于{' '}
                  <time dateTime={run.finishedAt}>{new Date(run.finishedAt).toLocaleString()}</time>
                </span>
              )}
              <span>目标版本 {run.targetVersion}</span>
              <button
                type="button"
                aria-expanded={selected === run.id}
                onClick={() => setSelected(selected === run.id ? undefined : run.id)}
              >
                关联调用
              </button>
            </li>
          ))}
        </ul>
      )}
      {history?.next && (
        <button type="button" disabled={busy} onClick={() => load(history.next)}>
          加载较早任务
        </button>
      )}
      {selected && <ModelCallHistory key={selected} scope={scope} previewId={selected} />}
    </section>
  );
}

function ModelCallHistory({
  scope,
  previewId,
}: {
  scope: PreviewHistoryScope;
  previewId?: string;
}) {
  type Page = DesktopOperations['runtime.modelCalls'][1];
  const { projectId, branchId } = scope;
  const [history, setHistory] = useState<Page>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [request, setRequest] = useState<{ before: string | null }>({ before: null });

  useEffect(() => {
    let live = true;
    void workspace('runtime.modelCalls', {
      projectId,
      branchId,
      before: request.before,
      ...(previewId ? { previewId } : {}),
    })
      .then((page) => {
        if (live)
          setHistory((previous) => ({
            ...page,
            items: request.before ? [...(previous?.items ?? []), ...page.items] : page.items,
          }));
      })
      .catch((cause: unknown) => {
        if (live) setError(explain(cause));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [projectId, branchId, previewId, request]);

  function load(before: string | null) {
    setError('');
    setBusy(true);
    setRequest({ before });
  }

  const heading = previewId ? 'preview-linked-calls-title' : 'model-call-history-title';
  return (
    <section aria-labelledby={heading} aria-busy={busy}>
      <h2 id={heading}>{previewId ? '所选任务的模型调用' : '模型调用历史'}</h2>
      <button type="button" disabled={busy} onClick={() => load(null)}>
        刷新调用记录
      </button>
      {busy && <p role="status">正在读取调用记录…</p>}
      {error && <p role="alert">{error}</p>}
      {history?.items.length === 0 && (
        <p>{previewId ? '此任务暂无模型调用记录。' : '此分支暂无公开预览的模型调用记录。'}</p>
      )}
      {!!history?.items.length && (
        <ul className="work-list">
          {history.items.map((call) => (
            <li key={call.id}>
              <strong>{kindLabel[call.kind]}</strong>
              <span>{callStatus[call.status]}</span>
              <time dateTime={call.startedAt}>{new Date(call.startedAt).toLocaleString()}</time>
              {call.provider && call.model && (
                <span>
                  {call.provider} / {call.model}
                </span>
              )}
              {(call.inputTokens !== null || call.outputTokens !== null) && (
                <span>
                  输入 {call.inputTokens ?? '未记录'} · 输出 {call.outputTokens ?? '未记录'}
                </span>
              )}
              {call.elapsedMs !== null && <span>{call.elapsedMs} ms</span>}
            </li>
          ))}
        </ul>
      )}
      {history?.next && (
        <button type="button" disabled={busy} onClick={() => load(history.next)}>
          加载较早记录
        </button>
      )}
    </section>
  );
}

function PreviewMonitor({
  scope,
  readOnly,
}: {
  scope: { projectId: string; branchId: string };
  readOnly: boolean;
}) {
  const { projectId, branchId } = scope;
  const [runs, setRuns] = useState<PreviewRun[]>();
  const [error, setError] = useState('');
  const [cancelError, setCancelError] = useState('');
  const [cancelling, setCancelling] = useState<string>();

  async function cancel(jobId: string) {
    setCancelling(jobId);
    setCancelError('');
    try {
      const { status } = await workspace('runtime.cancelPreview', { ...scope, jobId });
      setRuns((current) =>
        current?.map((run) =>
          run.id === jobId && run.status === 'running' ? { ...run, status } : run,
        ),
      );
    } catch (cause) {
      setCancelError(explain(cause));
    } finally {
      setCancelling(undefined);
    }
  }

  useEffect(() => {
    let closed = false;
    let timer: number | undefined;
    async function refresh() {
      try {
        const items = await workspace('runtime.previewRuns', { projectId, branchId });
        if (!closed) {
          setRuns(items);
          setError('');
        }
      } catch (cause) {
        if (!closed) {
          setRuns(undefined);
          setError(explain(cause));
        }
      } finally {
        if (!closed) timer = window.setTimeout(() => void refresh(), 4000);
      }
    }
    void refresh();
    return () => {
      closed = true;
      window.clearTimeout(timer);
    };
  }, [projectId, branchId]);

  return (
    <section aria-labelledby="preview-runs-title">
      <h2 id="preview-runs-title">本会话模型预览</h2>
      {error ? <p role="alert">{error}</p> : !runs ? <p role="status">正在读取模型任务…</p> : null}
      {cancelError && <p role="alert">{cancelError}</p>}
      {runs?.length === 0 && <p>此分支暂无模型预览任务。</p>}
      {runs && runs.length > 0 && (
        <ul className="work-list">
          {runs.map((run) => (
            <li key={run.id}>
              <strong>
                {run.definition
                  ? `${run.definition} · ${kindLabel[run.kind]}`
                  : kindLabel[run.kind]}
              </strong>
              <span>{statusLabel[run.status]}</span>
              {!readOnly && run.status === 'running' && (
                <button
                  type="button"
                  disabled={cancelling !== undefined}
                  onClick={() => void cancel(run.id)}
                >
                  取消预览
                </button>
              )}
              <time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString()}</time>
              <span>目标版本 {run.targetVersion}</span>
              {run.metrics && (
                <span>
                  {run.metrics.provider} / {run.metrics.model} · 输入{' '}
                  {run.metrics.input_tokens ?? '未记录'} · 输出{' '}
                  {run.metrics.output_tokens ?? '未记录'} · {run.metrics.elapsed_ms} ms
                </span>
              )}
              {run.reviewMetrics && (
                <span>
                  复核：{run.reviewMetrics.provider} / {run.reviewMetrics.model} · 输入{' '}
                  {run.reviewMetrics.input_tokens ?? '未记录'} · 输出{' '}
                  {run.reviewMetrics.output_tokens ?? '未记录'} · {run.reviewMetrics.elapsed_ms} ms
                </span>
              )}
              <a
                href={
                  run.kind === 'writer' || run.kind === 'continuity'
                    ? `#/writing?id=${run.targetId}&version=${run.targetVersion}`
                    : run.kind.startsWith('agent:')
                      ? '#/agents'
                      : '#/studio'
                }
              >
                {run.kind === 'writer' || run.kind === 'continuity'
                  ? '写作工作台'
                  : run.kind.startsWith('agent:')
                    ? 'Agent 中心'
                    : '创作工作室'}
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
