import { useEffect, useRef, useState } from 'react';
import type { DesktopOperations } from '../../../packages/shared-types/desktop-workspace';
import { Lock, MessageSquareLock, RotateCcw, Sparkles } from './ui/icons';
import { explain, workspace } from './workspace-api';

type Scope = Omit<DesktopOperations['advisor.start'][0], 'question'>;
type Advice = Extract<DesktopOperations['advisor.poll'][1], { status: 'ready' }>['preview'];

export function CreativeAdvisor({ scope }: { scope: Scope }) {
  const [question, setQuestion] = useState('');
  const [advice, setAdvice] = useState<Advice>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function consult() {
    if (active.current || !question.trim()) return;
    const controller = new AbortController();
    active.current = controller;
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
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section
      aria-label="创作顾问"
      aria-busy={busy}
      className="advisor-private-shell"
      style={{ display: 'grid', gap: 16 }}
    >
      <header
        className="work-row"
        style={{
          justifyContent: 'space-between',
          paddingBlockEnd: 12,
          borderBlockEnd: '1px solid var(--border-subtle)',
        }}
      >
        <div className="work-row">
          <MessageSquareLock size={16} strokeWidth={1.6} aria-hidden="true" />
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>创作顾问 · 私密隔间</h2>
        </div>
        <span className="workbench-pill">
          <Lock size={11} strokeWidth={1.7} aria-hidden="true" />
          隔离模式：永不写入正史、记忆、上下文或导出
        </span>
      </header>

      <form
        className="work-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void consult();
        }}
      >
        <label>
          <span>私密咨询内容（仅当前会话内存可见，关闭或清除即销毁）</span>
          <textarea
            rows={7}
            required
            maxLength={10000}
            disabled={busy}
            placeholder="例如：帮我推演主角在第 12 章背叛盟友后的三种叙事后果，以及如何避免人设崩塌……"
            value={question}
            onChange={(event) => setQuestion(event.currentTarget.value)}
          />
        </label>
        <div className="work-row">
          <button className="btn-primary" disabled={busy || !question.trim()}>
            <Sparkles size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{busy ? '顾问分析中…' : '发起私密咨询'}</span>
          </button>
          {(question || advice) && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setQuestion('');
                setAdvice(undefined);
                setError('');
              }}
            >
              <RotateCcw size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>清除本次会话</span>
            </button>
          )}
        </div>
      </form>

      {busy && <p role="status">顾问正在私密隔间内分析…</p>}
      {error && <p role="alert">{error}</p>}

      {advice && (
        <section
          aria-label="顾问回复"
          className="story-history"
          style={{ display: 'grid', gap: 14, background: 'var(--surface-panel)' }}
        >
          <div className="work-row" style={{ justifyContent: 'space-between' }}>
            <span className="workbench-pill">私密回复 · 不会进入任何档案</span>
            <span className="neural-stat-mono">{advice.trace.model}</span>
          </div>

          <div>
            <h3 style={{ margin: '0 0 6px', fontSize: 13.5, fontWeight: 600 }}>核心观点</h3>
            <p style={{ margin: 0, color: 'var(--ink-body)', whiteSpace: 'pre-wrap' }}>
              {advice.perspective}
            </p>
          </div>

          {!!advice.alternatives.length && (
            <div>
              <h3 style={{ margin: '0 0 6px', fontSize: 13.5, fontWeight: 600 }}>可选方向</h3>
              <ul className="work-list">
                {advice.alternatives.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          {!!advice.questions.length && (
            <div>
              <h3 style={{ margin: '0 0 6px', fontSize: 13.5, fontWeight: 600 }}>待思考的问题</h3>
              <ul className="work-list">
                {advice.questions.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </section>
  );
}
