import { useEffect, useRef, useState } from 'react';
import type { DesktopOperations } from '../../../packages/shared-types/desktop-workspace';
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
    <section aria-label="创作顾问" aria-busy={busy}>
      <h2>创作顾问</h2>
      <form
        className="story-history"
        onSubmit={(event) => {
          event.preventDefault();
          void consult();
        }}
      >
        <label>
          咨询内容
          <textarea
            rows={8}
            required
            maxLength={10000}
            disabled={busy}
            value={question}
            onChange={(event) => setQuestion(event.currentTarget.value)}
          />
        </label>
        <button disabled={busy || !question.trim()}>发起私密咨询</button>
      </form>
      {busy && <p role="status">顾问正在分析…</p>}
      {error && <p role="alert">{error}</p>}
      {advice && (
        <section aria-label="顾问回复" className="story-history">
          <p>当前会话私密回复 · {advice.trace.model}</p>
          <h3>顾问观点</h3>
          <p>{advice.perspective}</p>
          {!!advice.alternatives.length && (
            <>
              <h3>可选方向</h3>
              <ul>
                {advice.alternatives.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </>
          )}
          {!!advice.questions.length && (
            <>
              <h3>待考虑的问题</h3>
              <ul>
                {advice.questions.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              setQuestion('');
              setAdvice(undefined);
            }}
          >
            清除咨询
          </button>
        </section>
      )}
    </section>
  );
}
