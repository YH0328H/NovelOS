import { useEffect, useRef, useState } from 'react';
import type { DesktopOperations } from '../../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from '../workspace-api';
import { Sparkles } from './icons';
import { useToast } from './ToastProvider';

type Scope = { projectId: string; branchId: string };
type DispatchResult = DesktopOperations['director.dispatch'][1];
type DispatchTask = DispatchResult['tasks'][number];
type Turn = DesktopOperations['chat.threadRead'][1]['turns'][number];

const QUICK_STARTERS = [
  '我想写一部赛博长安悬疑长篇：主角「林烬」是钟表匠，拨慢怀表可回溯一分钟，代价是遗忘亲友，幕后组织「司天监」正在收割时间裂缝。',
  '帮我从零构思一部东方克苏鲁修仙长篇：主角意外获得能看见“世界错误代码”的眼睛，请先铺开前三章大纲、核心人物与伏笔。',
  '我想写一部现代商战推理小说：两位昔日合伙人在百亿并购前夜反目，请帮我设计多线时间轴、人物关系图谱和第一章开篇草稿。',
];

export function DirectorHomeChat({
  active,
  scope,
  projectName,
  branchName,
  readOnly,
  onConnect,
  onQuickCreateProject,
  onOpenSpatial,
}: {
  active: boolean;
  scope?: Scope;
  projectName?: string;
  branchName?: string;
  readOnly: boolean;
  onConnect: () => void;
  onQuickCreateProject: (name: string) => Promise<Scope | undefined>;
  onOpenSpatial: () => void;
}) {
  const { push } = useToast();
  const [threadId, setThreadId] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [applying, setApplying] = useState(false);
  const [dispatchResult, setDispatchResult] = useState<DispatchResult | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [lastApplied, setLastApplied] = useState<DesktopOperations['director.apply'][1] | null>(
    null,
  );
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setThreadId(null);
    setTurns([]);
    setDispatchResult(null);
    setLastApplied(null);
  }, [scope?.projectId, scope?.branchId]);

  const ensureScope = async (seedText: string): Promise<Scope | undefined> => {
    if (scope) return scope;
    if (!active) {
      onConnect();
      push('正在连接本地作者会话，请稍候片刻再发送。', { tone: 'info' });
      return undefined;
    }
    const cleanTitle = seedText
      .replace(/[「」【】\s]+/g, ' ')
      .trim()
      .slice(0, 18);
    const created = await onQuickCreateProject(cleanTitle || '新长篇企划');
    if (created) {
      push(`已自动为你创建新书「${cleanTitle || '新长篇企划'}」并进入主分支！`, {
        tone: 'success',
      });
    }
    return created;
  };

  const sendMessage = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || sending || readOnly) return;
    setSending(true);
    try {
      const targetScope = await ensureScope(text);
      if (!targetScope) return;
      let tid = threadId;
      if (!tid) {
        const created = await workspace('chat.threadCreate', {
          ...targetScope,
          title: `总导演讨论 · ${text.slice(0, 16)}`,
          agentRole: 'plot',
        });
        tid = created.id;
        setThreadId(tid);
      }
      setInput('');
      await workspace('chat.send', {
        ...targetScope,
        threadId: tid,
        content: text,
      });
      const detail = await workspace('chat.threadRead', {
        ...targetScope,
        threadId: tid,
      });
      setTurns(detail.turns);
    } catch (err) {
      push(explain(err), { tone: 'error' });
    } finally {
      setSending(false);
    }
  };

  const dispatchToAgents = async () => {
    const brief = input.trim();
    if (!brief && turns.length === 0) {
      push('请先在对话框里输入你的故事想法，或点下方示例一键开聊。', { tone: 'info' });
      return;
    }
    setDispatching(true);
    setLastApplied(null);
    try {
      const targetScope = await ensureScope(brief || turns[0]?.content || '新作品');
      if (!targetScope) return;
      const res = await workspace('director.dispatch', {
        ...targetScope,
        brief,
        threadId: threadId ?? undefined,
      });
      setDispatchResult(res);
      const init: Record<string, boolean> = {};
      for (const t of res.tasks) init[t.id] = true;
      setChecked(init);
      push(`总导演已指派 5 位专家填好 ${res.tasks.length} 项内容，请勾选后一键入库（零手填）。`, {
        tone: 'success',
      });
    } catch (err) {
      push(explain(err), { tone: 'error' });
    } finally {
      setDispatching(false);
    }
  };

  const applyAllChecked = async () => {
    if (!dispatchResult || !scope) return;
    const picked = dispatchResult.tasks.filter((t) => checked[t.id]);
    if (!picked.length) {
      push('请至少勾选一项专家填写的成果。', { tone: 'info' });
      return;
    }
    setApplying(true);
    try {
      const res = await workspace('director.apply', {
        ...scope,
        tasks: picked.map((t) => ({
          targetModule: t.targetModule,
          title: t.title,
          payload: t.payload,
        })),
      });
      setLastApplied(res);
      push(
        `已自动写入 ${res.totalApplied} 项成果至世界书、泳道时间轴、记忆图谱与草稿箱（未越权改写正史）！`,
        { tone: 'success' },
      );
    } catch (err) {
      push(explain(err), { tone: 'error' });
    } finally {
      setApplying(false);
    }
  };

  const checkedCount = dispatchResult
    ? dispatchResult.tasks.filter((t) => checked[t.id]).length
    : 0;

  return (
    <div
      style={{
        maxWidth: 960,
        margin: '0 auto',
        padding: '24px 20px 40px',
        display: 'grid',
        gap: 18,
      }}
    >
      {/* Top minimal header */}
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: 22, letterSpacing: '-0.02em' }}>
            总导演主控台 · 聊想法，专家替你填好一切
          </h1>
          <p className="muted" style={{ margin: '6px 0 0', fontSize: 13 }}>
            {scope
              ? `当前作品：${projectName ?? '已选作品'} / ${branchName ?? '主分支'} — 聊完点击「交给各专家自动填表」，无需去各页面手动录入。`
              : active
                ? '直接说出你想写的故事，发送时将自动为你建书并开启多专家协作。'
                : '本地会话未连接，点右侧连接后即可直接开聊。'}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {!active && (
            <button type="button" className="primary" onClick={onConnect}>
              连接作者会话
            </button>
          )}
          <button type="button" className="secondary" onClick={onOpenSpatial}>
            切换到空间总览
          </button>
        </div>
      </header>

      {/* Conversation stream */}
      {turns.length > 0 && (
        <section
          className="card"
          style={{
            display: 'grid',
            gap: 12,
            maxHeight: 380,
            overflowY: 'auto',
            padding: 16,
          }}
        >
          {turns.map((turn) => (
            <article
              key={turn.id}
              style={{
                padding: '10px 14px',
                borderRadius: 'var(--radius-md)',
                background:
                  turn.role === 'user' ? 'var(--surface-elevated)' : 'var(--surface-canvas)',
                border:
                  turn.role === 'user'
                    ? '1px solid var(--accent-primary)'
                    : '1px solid var(--border-subtle)',
                display: 'grid',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                <strong>{turn.role === 'user' ? '你（作者）' : '总导演主控'}</strong>
                <span className="muted">#{turn.seq}</span>
              </div>
              <div style={{ whiteSpace: 'pre-wrap', fontSize: 14, lineHeight: 1.65 }}>
                {turn.content}
              </div>
            </article>
          ))}
        </section>
      )}

      {/* Main chat composer (front and center) */}
      <section
        className="card"
        style={{
          display: 'grid',
          gap: 12,
          padding: 16,
          border: '1px solid var(--accent-primary)',
        }}
      >
        <textarea
          ref={inputRef}
          rows={turns.length === 0 ? 5 : 3}
          value={input}
          disabled={sending || dispatching || readOnly}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              void sendMessage();
            }
          }}
          placeholder="直接告诉我你想写什么故事、角色、冲突或修改意见……（Ctrl+Enter 发送对话；也可以写完直接点「交给各专家自动填表」）"
          style={{ width: '100%', fontSize: 15, lineHeight: 1.6, resize: 'vertical' }}
        />
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <span className="muted" style={{ fontSize: 12 }}>
            总导演负责讨论与分工，世界设定官 / 人物导演 / 剧情策划 / 记忆管理员 / 执笔写手自动填表
          </span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="secondary"
              disabled={sending || dispatching || readOnly || !input.trim()}
              onClick={() => void sendMessage()}
            >
              {sending ? '总导演思考中…' : '继续讨论（发送）'}
            </button>
            <button
              type="button"
              className="primary"
              disabled={sending || dispatching || readOnly || (!input.trim() && turns.length === 0)}
              onClick={() => void dispatchToAgents()}
            >
              <Sparkles size={14} strokeWidth={1.8} aria-hidden="true" />
              <span>{dispatching ? '各专家正在自动填表…' : '交给各专家自动填表'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Quick starter chips when fresh */}
      {turns.length === 0 && !dispatchResult && (
        <div style={{ display: 'grid', gap: 8 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            不知道怎么开头？点下面任意灵感直接填入，再点「交给各专家自动填表」立刻体验零手填建书：
          </span>
          <div style={{ display: 'grid', gap: 8 }}>
            {QUICK_STARTERS.map((sample, idx) => (
              <button
                key={idx}
                type="button"
                className="secondary"
                style={{
                  textAlign: 'left',
                  padding: '10px 14px',
                  fontSize: 13,
                  lineHeight: 1.5,
                  whiteSpace: 'normal',
                }}
                onClick={() => {
                  setInput(sample);
                  inputRef.current?.focus();
                }}
              >
                {sample}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Multi-agent auto-filled review & one-click apply card */}
      {dispatchResult && (
        <section className="card" style={{ display: 'grid', gap: 12, padding: 16 }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div>
              <h3 style={{ margin: 0, fontSize: 16 }}>
                专家自动填表成果单（已勾选 {checkedCount} / {dispatchResult.tasks.length}）
              </h3>
              <p className="muted" style={{ margin: '4px 0 0', fontSize: 12 }}>
                {dispatchResult.directorNote} · 来源：{dispatchResult.provider} /{' '}
                {dispatchResult.model}
              </p>
            </div>
            <button
              type="button"
              className="primary"
              disabled={applying || readOnly || checkedCount === 0}
              onClick={() => void applyAllChecked()}
            >
              {applying ? '正在写入各模块…' : `一键全部入库（${checkedCount} 项，零手填）`}
            </button>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))',
              gap: 10,
            }}
          >
            {dispatchResult.tasks.map((task: DispatchTask) => {
              const on = Boolean(checked[task.id]);
              return (
                <label
                  key={task.id}
                  style={{
                    display: 'grid',
                    gap: 6,
                    padding: 12,
                    borderRadius: 'var(--radius-md)',
                    border: on
                      ? '1px solid var(--accent-primary)'
                      : '1px solid var(--border-subtle)',
                    background: 'var(--surface-elevated)',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={(e) =>
                        setChecked((prev) => ({ ...prev, [task.id]: e.target.checked }))
                      }
                    />
                    <span className="pill" style={{ fontSize: 11 }}>
                      {task.agentName}
                    </span>
                    <span className="muted" style={{ fontSize: 11, marginInlineStart: 'auto' }}>
                      → {task.moduleLabel}
                    </span>
                  </div>
                  <strong style={{ fontSize: 13 }}>{task.title}</strong>
                  <p className="muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.5 }}>
                    {task.summary}
                  </p>
                </label>
              );
            })}
          </div>

          {lastApplied && (
            <div
              style={{
                padding: 12,
                borderRadius: 'var(--radius-md)',
                background: 'var(--surface-elevated)',
                border: '1px solid var(--accent-primary)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: 13 }}>
                ✓ 已自动落库 <strong>{lastApplied.totalApplied}</strong> 项！可直接前往查看成品：
              </span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <a className="swiss-btn" href="#/timeline">
                  查看多线泳道时间轴
                </a>
                <a className="swiss-btn" href="#/memory">
                  查看世界书与记忆图谱
                </a>
                <a className="swiss-btn" href="#/writing">
                  前往写作台
                </a>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
