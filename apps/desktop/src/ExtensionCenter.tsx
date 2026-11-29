import { FormCard, ConfirmButton, useConfirmAction } from './ui/ConfirmPopover';
import { useEffect, useRef, useState } from 'react';
import type {
  AgentPolicy,
  CustomAgent,
  DesktopOperations,
  SpecialistRole,
  WritingSkill,
} from '../../../packages/shared-types/desktop-workspace';
import { agents } from './AgentCenter';
import { KnowledgePacks } from './KnowledgePacks';
import { WorkflowPacks } from './WorkflowPacks';
import { explain, workspace } from './workspace-api';

const blank = { name: '', instruction: '', enabled: true, role: 'world' as SpecialistRole };
type Scope = { projectId: string; branchId: string };
type Definition = WritingSkill & Partial<Pick<CustomAgent, 'role'>>;
const fields = (item?: Definition) =>
  item
    ? {
        name: item.name,
        instruction: item.instruction,
        enabled: item.enabled,
        role: item.role ?? blank.role,
      }
    : blank;

export function ExtensionCenter({ scope, readOnly }: { scope: Scope; readOnly: boolean }) {
  const [view, setView] = useState<'skills' | 'agents' | 'knowledge' | 'workflows' | 'connectors'>(
    'skills',
  );
  const id = `${scope.projectId}:${scope.branchId}`;
  return (
    <section aria-label="扩展中心">
      <div className="work-row command-view" role="group" aria-label="分支扩展">
        <button type="button" aria-pressed={view === 'skills'} onClick={() => setView('skills')}>
          创作技能
        </button>
        <button type="button" aria-pressed={view === 'agents'} onClick={() => setView('agents')}>
          自定义 Agent
        </button>
        <button
          type="button"
          aria-pressed={view === 'knowledge'}
          onClick={() => setView('knowledge')}
        >
          知识包
        </button>
        <button
          type="button"
          aria-pressed={view === 'workflows'}
          onClick={() => setView('workflows')}
        >
          工作流包
        </button>
        {!readOnly && (
          <button
            type="button"
            aria-pressed={view === 'connectors'}
            onClick={() => setView('connectors')}
          >
            本机连接器
          </button>
        )}
      </div>
      <div hidden={view !== 'skills'}>
        <WritingSkills key={id} scope={scope} readOnly={readOnly} />
      </div>
      <div hidden={view !== 'agents'}>
        <WritingSkills key={id} scope={scope} readOnly={readOnly} agent />
      </div>
      <div hidden={view !== 'knowledge'}>
        <KnowledgePacks key={id} scope={scope} readOnly={readOnly} />
      </div>
      <div hidden={view !== 'workflows'}>
        <WorkflowPacks key={id} scope={scope} readOnly={readOnly} />
      </div>
      {!readOnly && view === 'connectors' && <ConnectorCatalog key={id} scope={scope} />}
    </section>
  );
}

function ConnectorCatalog({ scope }: { scope: Scope }) {
  const [endpoint, setEndpoint] = useState('');
  const [catalog, setCatalog] = useState<DesktopOperations['connector.discover'][1]>();
  const [selected, setSelected] = useState('');
  const [input, setInput] = useState('{}');
  const [output, setOutput] = useState<DesktopOperations['connector.call'][1]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const tool = catalog?.tools.find((item) => item.name === selected && item.declaredReadOnly);
  const local = /^http:\/\/(127\.0\.0\.1|\[::1\]):[0-9]{1,5}\/[A-Za-z0-9._~/-]*$/.test(
    endpoint.trim(),
  );
  return (
    <section aria-label="本机 MCP 目录" aria-busy={busy}>
      <h2>本机 MCP 目录</h2>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (!local || busy) return;
          setBusy(true);
          setError('');
          setCatalog(undefined);
          setSelected('');
          setOutput(undefined);
          try {
            setCatalog(
              await workspace('connector.discover', { ...scope, endpoint: endpoint.trim() }),
            );
          } catch (cause) {
            setError(cause === 'INVALID_REQUEST' ? '本机服务地址或端口无效。' : explain(cause));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          本机服务地址{' '}
          <input
            value={endpoint}
            placeholder="http://127.0.0.1:8765/mcp"
            maxLength={256}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            onChange={(event) => {
              setEndpoint(event.currentTarget.value);
              setCatalog(undefined);
              setSelected('');
              setOutput(undefined);
              setError('');
            }}
          />
        </label>
        <button disabled={busy || !local}>{busy ? '正在读取目录…' : '读取工具目录'}</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {catalog && (
        <>
          <h3>
            {catalog.server}
            {catalog.version ? ` · ${catalog.version}` : ''}
          </h3>
          <p role="status">
            MCP {catalog.protocol} · {catalog.tools.length} 个工具
            {catalog.truncated ? '（目录未完整读取）' : ''}
          </p>
          {!catalog.tools.length && <p>服务未提供工具。</p>}
          <ul className="work-list">
            {catalog.tools.map((tool) => (
              <li key={tool.name}>
                <strong>{tool.name}</strong>
                <span>{tool.declaredReadOnly ? '服务声明为只读' : '服务未声明只读'}</span>
                {tool.description && <p>{tool.description}</p>}
                {tool.declaredReadOnly && (
                  <button
                    type="button"
                    disabled={busy}
                    aria-pressed={selected === tool.name}
                    onClick={() => {
                      setSelected(tool.name);
                      setInput('{}');
                      setOutput(undefined);
                      setError('');
                    }}
                  >
                    选择工具
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {tool && (
        <form aria-label="本机工具调用" onSubmit={(event) => event.preventDefault()}>
          <h3>{tool.name}</h3>
          <details>
            <summary>参数声明</summary>
            <textarea readOnly rows={4} value={tool.schema} aria-label="参数声明" />
          </details>
          <label>
            参数（JSON）
            <textarea
              rows={4}
              value={input}
              maxLength={8192}
              disabled={busy}
              onChange={(event) => setInput(event.currentTarget.value)}
            />
          </label>
          <ConfirmButton
            key={JSON.stringify([endpoint, tool.name, tool.revision, input])}
            disabled={busy}
            label={busy ? '正在等待工具…' : '确认并调用一次'}
            message={`将填写的参数发送给 ${endpoint.trim()} 并调用 ${tool.name} 一次？服务声明只读，但实际行为由服务决定。`}
            onConfirm={async () => {
              if (busy) return;
              let args: Record<string, unknown>;
              try {
                const value: unknown = JSON.parse(input);
                if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
                args = value as Record<string, unknown>;
              } catch {
                setError('工具参数必须是 JSON 对象。');
                return;
              }

              setBusy(true);
              setError('');
              setOutput(undefined);
              try {
                setOutput(
                  await workspace('connector.call', {
                    ...scope,
                    endpoint: endpoint.trim(),
                    name: tool.name,
                    revision: tool.revision,
                    arguments: args,
                    confirmed: true,
                    commandId: crypto.randomUUID(),
                  }),
                );
              } catch (cause) {
                setError(
                  cause === 'CONNECTOR_UNAVAILABLE'
                    ? '未收到有效工具结果。本次调用可能已经执行，不会自动重试。'
                    : explain(cause),
                );
              } finally {
                setBusy(false);
              }
            }}
          />
        </form>
      )}
      {output && (
        <section aria-label="工具结果">
          <h3>{output.isError ? '工具报告错误' : '工具结果'}</h3>
          {output.text.length > 0 && (
            <textarea readOnly rows={6} value={output.text.join('\n\n')} aria-label="文本结果" />
          )}
          {output.structuredContent != null && (
            <textarea
              readOnly
              rows={6}
              value={JSON.stringify(output.structuredContent, null, 2)}
              aria-label="结构化结果"
            />
          )}
          {!output.text.length && output.structuredContent == null && (
            <p>工具未返回可显示的文本或结构化结果。</p>
          )}
        </section>
      )}
    </section>
  );
}

function WritingSkills({
  scope,
  readOnly,
  agent = false,
}: {
  scope: Scope;
  readOnly: boolean;
  agent?: boolean;
}) {
  const { confirmAction, renderConfirmation } = useConfirmAction();
  const [items, setItems] = useState<Definition[]>([]);
  const [after, setAfter] = useState<string | null>(null);
  const [current, setCurrent] = useState<Definition>();
  const [history, setHistory] = useState<Definition>();
  const [draft, setDraft] = useState(blank);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const retry = useRef<{ fingerprint: string; commandId: string } | undefined>(undefined);
  const dirty = JSON.stringify(draft) !== JSON.stringify(fields(current));
  const { projectId, branchId } = scope;
  const label = agent ? '自定义 Agent' : '创作技能';
  const listOperation = agent ? 'agent.definitionList' : 'skill.list';
  const readOperation = agent ? 'agent.definitionRead' : 'skill.read';

  useEffect(() => {
    let active = true;
    void workspace(listOperation, { projectId, branchId, after: null })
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
  }, [projectId, branchId, listOperation]);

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

  function select(item?: Definition) {
    confirmAction(
      Boolean(dirty),
      `放弃未保存的${label}修改？`,
      () => {
        setCurrent(item);
        setDraft(fields(item));
        setHistory(undefined);
        setNotice('');
        setError('');
      },
      '确认放弃',
    );
  }

  return (
    <section aria-label={label} aria-busy={busy} data-unsaved-work={dirty || undefined}>
      {renderConfirmation(busy)}
      <h2>{label}</h2>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="story-columns">
        <div>
          {!readOnly && (
            <button type="button" disabled={busy} onClick={() => select()}>
              新建{agent ? ' Agent' : '技能'}
            </button>
          )}
          {!busy && !items.length && <p>此分支没有{label}。</p>}
          <ul className="story-records">
            {items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={current?.id === item.id}
                  onClick={() => select(item)}
                >
                  <span>{item.name}</span>
                  <small>
                    {item.role && `${agents[item.role]} · `}版本 {item.version} ·{' '}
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
                  const batch = await workspace(listOperation, { ...scope, after });
                  setItems((previous) => [
                    ...previous,
                    ...batch.filter((item) => !previous.some((entry) => entry.id === item.id)),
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
          <div>
            <form
              className="story-history"
              onSubmit={(event) => {
                event.preventDefault();
                if (readOnly || !dirty || !draft.name.trim() || !draft.instruction.trim()) return;
                void run(async () => {
                  const { role, ...base } = draft;
                  const input = {
                    ...scope,
                    id: current?.id ?? null,
                    expected: current?.version ?? 0,
                    ...base,
                  };
                  const fingerprint = JSON.stringify(agent ? { ...input, role } : input);
                  if (retry.current?.fingerprint !== fingerprint)
                    retry.current = { fingerprint, commandId: crypto.randomUUID() };
                  const command = { ...input, commandId: retry.current.commandId };
                  const item = agent
                    ? await workspace('agent.definitionSave', { ...command, role })
                    : await workspace('skill.save', command);
                  retry.current = undefined;
                  setItems((previous) =>
                    previous.some((entry) => entry.id === item.id)
                      ? previous.map((entry) => (entry.id === item.id ? item : entry))
                      : [item, ...previous],
                  );
                  setCurrent(item);
                  setDraft(fields(item));
                  setHistory(undefined);
                  setNotice(`已保存版本 ${item.version}`);
                });
              }}
            >
              <FormCard heading="扩展定义">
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
                {agent && (
                  <label>
                    专业角色
                    <select
                      disabled={busy || readOnly}
                      value={draft.role}
                      onChange={(event) =>
                        setDraft({ ...draft, role: event.currentTarget.value as SpecialistRole })
                      }
                    >
                      {Object.entries(agents).map(([role, name]) => (
                        <option disabled={busy || readOnly} key={role} value={role}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  {agent ? '任务指令' : '写作指令'}
                  <textarea
                    disabled={busy || readOnly}
                    required
                    maxLength={2000}
                    rows={8}
                    value={draft.instruction}
                    onChange={(event) =>
                      setDraft({ ...draft, instruction: event.currentTarget.value })
                    }
                  />
                </label>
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
                <button
                  disabled={
                    busy || readOnly || !dirty || !draft.name.trim() || !draft.instruction.trim()
                  }
                >
                  保存版本
                </button>
              </FormCard>
            </form>
            {agent && current && (
              <AgentRestrictions
                key={`${current.id}:${current.version}`}
                scope={scope}
                id={current.id}
                readOnly={readOnly}
              />
            )}
            {current && current.version > 1 && (
              <section className="story-history" aria-label={`${label}历史`}>
                <button
                  type="button"
                  disabled={busy || history?.version === 1}
                  onClick={() =>
                    void run(async () => {
                      setHistory(
                        await workspace(readOperation, {
                          ...scope,
                          id: current.id,
                          version: (history?.version ?? current.version) - 1,
                        }),
                      );
                    })
                  }
                >
                  上一个历史版本
                </button>
                {history && (
                  <>
                    <label>
                      {history.name} · {history.role && `${agents[history.role]} · `}版本{' '}
                      {history.version}
                      <textarea readOnly rows={6} value={history.instruction} />
                    </label>
                    <button
                      type="button"
                      disabled={busy || history.version >= current.version - 1}
                      onClick={() =>
                        void run(async () => {
                          setHistory(
                            await workspace(readOperation, {
                              ...scope,
                              id: current.id,
                              version: history.version + 1,
                            }),
                          );
                        })
                      }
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

function AgentRestrictions({
  scope,
  id,
  readOnly,
}: {
  scope: Scope;
  id: string;
  readOnly: boolean;
}) {
  const [policy, setPolicy] = useState<AgentPolicy>();
  const [draft, setDraft] = useState({ blockGeneration: false, blockReview: false });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const { projectId, branchId } = scope;
  const dirty =
    policy !== undefined &&
    (draft.blockGeneration !== policy.blockGeneration || draft.blockReview !== policy.blockReview);
  const labels = { author: '作者', project: '作品', branch: '分支' };

  useEffect(() => {
    let live = true;
    void workspace('agent.policyRead', { projectId, branchId, id })
      .then((value) => {
        if (live) {
          setPolicy(value);
          setDraft({ blockGeneration: value.blockGeneration, blockReview: value.blockReview });
        }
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
  }, [projectId, branchId, id]);

  return (
    <form
      className="story-history"
      aria-label="Agent 运行权限"
      aria-busy={busy}
      data-unsaved-work={dirty || undefined}
      onSubmit={async (event) => {
        event.preventDefault();
        if (!policy || busy || readOnly || !dirty) return;
        setBusy(true);
        setError('');
        try {
          setPolicy(
            await workspace('agent.policySave', {
              ...scope,
              id,
              expected: policy.version,
              ...draft,
            }),
          );
        } catch (cause) {
          setError(explain(cause));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3>运行权限</h3>
      {error && <p role="alert">{error}</p>}
      {policy && (
        <>
          {!!policy.inherited.length && (
            <p>已禁用 · 继承自：{policy.inherited.map((level) => labels[level]).join('、')}</p>
          )}
          <FormCard heading="专家权限">
            <label>
              <input
                disabled={busy || readOnly}
                type="checkbox"
                checked={draft.blockGeneration}
                onChange={(event) =>
                  setDraft({ ...draft, blockGeneration: event.currentTarget.checked })
                }
              />{' '}
              禁止模型生成与复核
            </label>
            <label>
              <input
                disabled={busy || readOnly}
                type="checkbox"
                checked={draft.blockReview}
                onChange={(event) =>
                  setDraft({ ...draft, blockReview: event.currentTarget.checked })
                }
              />{' '}
              禁止独立复核
            </label>
            {!readOnly && <button disabled={busy || readOnly || !dirty}>保存运行权限</button>}
          </FormCard>
        </>
      )}
    </form>
  );
}
