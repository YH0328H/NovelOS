import { useEffect, useRef, useState } from 'react';
import type {
  CommandBranchOverview,
  DesktopOperations,
} from '../../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from '../workspace-api';
import { Activity, Lock, MessageSquareLock, RotateCcw, ShieldCheck, Sparkles, X } from './icons';

type Advice = Extract<DesktopOperations['advisor.poll'][1], { status: 'ready' }>['preview'];

type Props = {
  open: boolean;
  onClose: () => void;
  scope?: { projectId: string; branchId: string };
  scopeLabel?: string;
  telemetry?: CommandBranchOverview;
};

export function SideChat({ open, onClose, scope, scopeLabel, telemetry }: Props) {
  const [tab, setTab] = useState<'advisor' | 'pulse'>('advisor');
  const [question, setQuestion] = useState('');
  const [advice, setAdvice] = useState<Advice>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const activeRef = useRef<AbortController | null>(null);

  useEffect(() => () => activeRef.current?.abort(), []);

  async function consult() {
    if (!scope || activeRef.current || !question.trim()) return;
    const controller = new AbortController();
    activeRef.current = controller;
    setBusy(true);
    setError('');
    setAdvice(undefined);
    try {
      const { jobId } = await workspace('advisor.start', { ...scope, question });
      for (let i = 0; i < 150 && !controller.signal.aborted; i++) {
        const result = await workspace('advisor.poll', { ...scope, jobId });
        if (controller.signal.aborted) return;
        if (result.status === 'ready') {
          setAdvice(result.preview);
          return;
        }
        await new Promise<void>((resolve) => window.setTimeout(resolve, 600));
      }
      if (!controller.signal.aborted) throw 'MODEL_UNAVAILABLE';
    } catch (cause) {
      if (!controller.signal.aborted) setError(explain(cause));
    } finally {
      activeRef.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (!open) return null;

  return (
    <aside className="sidechat-drawer" aria-label="SideChat 旁路助手">
      <header className="sidechat-header">
        <div className="spatial-segmented" role="tablist" aria-label="旁路面板模式">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'advisor'}
            aria-pressed={tab === 'advisor'}
            onClick={() => setTab('advisor')}
          >
            <MessageSquareLock size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>私密顾问</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'pulse'}
            aria-pressed={tab === 'pulse'}
            onClick={() => setTab('pulse')}
          >
            <Activity size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>分支脉搏</span>
          </button>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭 SideChat 旁路"
          onClick={onClose}
        >
          <X size={15} strokeWidth={1.6} aria-hidden="true" />
        </button>
      </header>

      {tab === 'advisor' ? (
        <div className="sidechat-body sidechat-advisor-pane">
          <div className="sidechat-isolation-strip">
            <Lock size={12} strokeWidth={1.7} aria-hidden="true" />
            <span>私密旁路 · 永不进入上下文、正史、记忆或导出</span>
          </div>

          {!scope ? (
            <p className="work-note" style={{ margin: '12px 0' }}>
              请先连接会话并选择作品与分支，再发起旁路私密推演。
            </p>
          ) : (
            <>
              <form
                className="work-editor"
                onSubmit={(event) => {
                  event.preventDefault();
                  void consult();
                }}
              >
                <label>
                  <span>当前范围：{scopeLabel}</span>
                  <textarea
                    rows={5}
                    required
                    maxLength={10000}
                    disabled={busy}
                    placeholder="不离开当前页面，直接向创作顾问推演剧情走向、人物动机或伏笔收束……"
                    value={question}
                    onChange={(event) => setQuestion(event.currentTarget.value)}
                  />
                </label>
                <div className="work-row">
                  <button
                    type="submit"
                    className="swiss-btn is-primary"
                    disabled={busy || !question.trim()}
                  >
                    <Sparkles size={13} strokeWidth={1.6} aria-hidden="true" />
                    <span>{busy ? '推演中…' : '旁路咨询'}</span>
                  </button>
                  {(question || advice) && (
                    <button
                      type="button"
                      className="swiss-btn"
                      disabled={busy}
                      onClick={() => {
                        setQuestion('');
                        setAdvice(undefined);
                        setError('');
                      }}
                    >
                      <RotateCcw size={13} strokeWidth={1.6} aria-hidden="true" />
                      <span>清空</span>
                    </button>
                  )}
                </div>
              </form>

              {error && <p role="alert">{error}</p>}

              {advice && (
                <div className="sidechat-reply">
                  <div className="work-row" style={{ justifyContent: 'space-between' }}>
                    <span className="workbench-pill">临时私密回复</span>
                    <span className="neural-stat-mono">{advice.trace.model}</span>
                  </div>
                  <p style={{ margin: 0, whiteSpace: 'pre-wrap', color: 'var(--ink-body)' }}>
                    {advice.perspective}
                  </p>
                  {advice.alternatives.length > 0 && (
                    <div>
                      <h4>可选方向</h4>
                      <ul>
                        {advice.alternatives.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {advice.questions.length > 0 && (
                    <div>
                      <h4>待确认问题</h4>
                      <ul>
                        {advice.questions.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="sidechat-body">
          <div className="sidechat-pulse-card">
            <span className="work-note">当前创作作用域</span>
            <strong>{scopeLabel ?? '尚未选择作品'}</strong>
          </div>

          <div className="kpi-grid" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
            <div className="kpi-card">
              <span className="kpi-label">待审批提案</span>
              <strong
                className="kpi-value"
                style={
                  telemetry && telemetry.approvals > 0
                    ? { color: 'var(--status-pending)' }
                    : undefined
                }
              >
                {telemetry?.approvals ?? 0}
              </strong>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">运行 / 排队</span>
              <strong className="kpi-value">
                {(telemetry?.running ?? 0) + (telemetry?.queued ?? 0)}
              </strong>
            </div>
          </div>

          <div style={{ display: 'grid', gap: 8 }}>
            <a className="swiss-btn is-primary" href="#/approvals" onClick={onClose}>
              <ShieldCheck size={14} strokeWidth={1.6} aria-hidden="true" />
              <span>打开审批中心</span>
            </a>
            <a className="swiss-btn" href="#/command" onClick={onClose}>
              <Activity size={14} strokeWidth={1.6} aria-hidden="true" />
              <span>打开 Command Center</span>
            </a>
          </div>
        </div>
      )}
    </aside>
  );
}
