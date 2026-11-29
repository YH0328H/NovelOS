import { FormCard } from './ui/ConfirmPopover';
import { useEffect, useState } from 'react';
import type {
  DesktopOperations,
  ExperiencePair,
  ExperienceResult,
  StoryDraftRevision,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

type Scope = { projectId: string; branchId: string };
const blank = () => ({ chapterId: '', before: 0, after: 0 });

function ExperienceVersions({
  scope,
  chapter,
  pair,
  edit,
}: {
  scope: Scope;
  chapter?: StoryDraftRevision;
  pair: ExperiencePair;
  edit: (patch: Partial<ExperiencePair>) => void;
}) {
  const [history, setHistory] = useState<DesktopOperations['story.manuscriptHistory'][1]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { projectId, branchId } = scope;
  const id = chapter?.id;
  const version = chapter?.version;
  useEffect(() => {
    if (!id || !version) return;
    let active = true;
    void workspace('story.manuscriptHistory', {
      projectId,
      branchId,
      id,
      version,
      before: null,
    }).then(
      (page) => {
        if (active) setHistory(page);
      },
      (cause: unknown) => {
        if (active) setError(explain(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [projectId, branchId, id, version]);

  async function more() {
    if (!id || !version || !history?.next || busy) return;
    setBusy(true);
    setError('');
    try {
      const page = await workspace('story.manuscriptHistory', {
        ...scope,
        id,
        version,
        before: history.next,
      });
      setHistory({ ...page, items: [...history.items, ...page.items] });
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  if (!id) return null;
  return (
    <>
      {(['before', 'after'] as const).map((key) => (
        <label key={key}>
          {key === 'before' ? '修改前正文' : '修改后正文'}{' '}
          <select
            value={pair[key]}
            required
            disabled={busy || !history?.items.length}
            onChange={(event) => edit({ [key]: Number(event.currentTarget.value) })}
          >
            <option value={0} disabled>
              选择版本
            </option>
            {history?.items.map((item) => (
              <option
                key={item.revision}
                value={item.revision}
                disabled={
                  key === 'before'
                    ? !!pair.after && item.revision >= pair.after
                    : item.revision <= pair.before
                }
              >
                版本 {item.revision} · {new Date(item.at).toLocaleString()}
              </option>
            ))}
          </select>
        </label>
      ))}
      {error && <p role="alert">{error}</p>}
      {history && history.items.length < 2 && <p>此章节尚无两个已保存版本。</p>}
      {history?.next != null && (
        <button type="button" disabled={busy} onClick={() => void more()}>
          更早的正文版本
        </button>
      )}
    </>
  );
}

export function StyleExperience({
  scope,
  stage,
}: {
  scope: Scope;
  stage?: (candidate: string) => void;
}) {
  const [mode, setMode] = useState<'manual' | 'collaborative'>('manual');
  const [chapters, setChapters] = useState<StoryDraftRevision[]>();
  const [after, setAfter] = useState<string | null>(null);
  const [pairs, setPairs] = useState<ExperiencePair[]>([blank()]);
  const [result, setResult] = useState<ExperienceResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(
        cause === 'NOT_FOUND' ? '未找到选定的正文版本。请核对章节及正文版本号。' : explain(cause),
      );
    } finally {
      setBusy(false);
    }
  }

  async function list(cursor: string | null) {
    const batch = await workspace('story.list', { ...scope, after: cursor });
    const found = batch.filter((item) => item.kind === 'chapter');
    setChapters((previous) =>
      cursor
        ? [
            ...(previous ?? []),
            ...found.filter((item) => !previous?.some((old) => old.id === item.id)),
          ]
        : found,
    );
    setAfter(batch.length === 20 ? batch.at(-1)!.id : null);
  }

  function edit(index: number, patch: Partial<ExperiencePair>) {
    setPairs((previous) => previous.map((row, i) => (i === index ? { ...row, ...patch } : row)));
    setResult(undefined);
  }

  const valid =
    pairs.every(
      ({ chapterId, before, after: last }) =>
        chapterId &&
        Number.isSafeInteger(before) &&
        Number.isSafeInteger(last) &&
        before >= 1 &&
        last > before,
    ) && new Set(pairs.map((row) => row.chapterId)).size === pairs.length;

  return (
    <section aria-label="风格演进" aria-busy={busy}>
      <h4>风格演进</h4>
      <label>
        编辑方式{' '}
        <select
          value={mode}
          disabled={busy}
          onChange={(event) => {
            const next = event.currentTarget.value as typeof mode;
            setMode(next);
            if (next === 'collaborative' && !chapters) void run(() => list(null));
          }}
        >
          <option value="manual">作者主导型</option>
          <option value="collaborative">协同演进型</option>
        </select>
      </label>
      <p className="workbench-editor-footer">
        {mode === 'manual'
          ? '作者主导型：由作者直接编写、冻结与回退风格档案，系统不主动总结或改动。'
          : '协同演进型：由作者主动挑选章节修改前/后版本，系统仅基于可重复统计信号给出候选建议，载入后仍需作者确认保存。'}
      </p>
      {mode === 'collaborative' && (
        <>
          {error && <p role="alert">{error}</p>}
          {busy && <p role="status">正在读取正文版本…</p>}
          {chapters?.length === 0 && !after && <p>此分支没有可选章节。</p>}
          <div className="work-row">
            <button type="button" disabled={busy} onClick={() => void run(() => list(null))}>
              刷新章节
            </button>
            {after && (
              <button type="button" disabled={busy} onClick={() => void run(() => list(after))}>
                更多章节
              </button>
            )}
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (busy || !valid) return;
              setResult(undefined);
              void run(async () =>
                setResult(await workspace('experience.compare', { ...scope, pairs })),
              );
            }}
          >
            <FormCard heading={<>正文版本对照</>}>
              {pairs.map((pair, index) => (
                <div className="work-row" key={index}>
                  <label>
                    章节 {index + 1}{' '}
                    <select
                      disabled={busy}
                      value={pair.chapterId}
                      required
                      onChange={(event) =>
                        edit(index, { ...blank(), chapterId: event.currentTarget.value })
                      }
                    >
                      <option disabled={busy} value="">
                        选择章节
                      </option>
                      {chapters?.map((item) => (
                        <option
                          key={item.id}
                          value={item.id}
                          disabled={
                            busy ||
                            pairs.some((other, i) => i !== index && other.chapterId === item.id)
                          }
                        >
                          {item.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <ExperienceVersions
                    key={pair.chapterId}
                    scope={scope}
                    chapter={chapters?.find((item) => item.id === pair.chapterId)}
                    pair={pair}
                    edit={(patch) => edit(index, patch)}
                  />
                  {pairs.length > 1 && (
                    <button
                      disabled={busy}
                      type="button"
                      onClick={() => {
                        setPairs(pairs.filter((_, i) => i !== index));
                        setResult(undefined);
                      }}
                    >
                      移除此对照
                    </button>
                  )}
                </div>
              ))}
              <div className="work-row">
                <button
                  type="button"
                  disabled={busy || pairs.length >= 5}
                  onClick={() => {
                    setPairs([...pairs, blank()]);
                    setResult(undefined);
                  }}
                >
                  添加章节对照
                </button>
                <button disabled={busy || !valid}>比较所选版本</button>
              </div>
            </FormCard>
          </form>
          {result && (
            <>
              <h4>版本观察</h4>
              <ul className="work-list">
                {result.evidence.map((item) => (
                  <li key={item.chapter_id}>
                    <strong>
                      {item.title} · 正文 {item.before} → {item.after}
                    </strong>
                    <span>
                      非空白字符 {item.previous.characters} → {item.current.characters}；句数估计{' '}
                      {item.previous.sentences} → {item.current.sentences}；非空行{' '}
                      {item.previous.paragraphs} → {item.current.paragraphs}
                    </span>
                  </li>
                ))}
              </ul>
              {result.signals.length === 0 && <p>未观察到平均句长或非空行长度的变化。</p>}
              <ul className="work-list">
                {result.signals.map((signal) => {
                  const unit = signal.unit === 'sentences' ? '句子' : '段落';
                  const length = signal.direction === 'shorter' ? '更短' : '更长';
                  const titles = (ids: string[]) =>
                    ids
                      .map(
                        (id) => result.evidence.find((item) => item.chapter_id === id)?.title ?? id,
                      )
                      .join('、');
                  return (
                    <li key={`${signal.unit}:${signal.direction}`}>
                      <strong>
                        {signal.unit === 'sentences' ? '平均句长估计' : '平均非空行长度'}
                        {length} · {signal.recurring ? '重复观察' : '证据不足以推断长期偏好'}
                      </strong>
                      <span>
                        支持：{titles(signal.supports)}
                        {signal.counters.length ? `；反向：${titles(signal.counters)}` : ''}
                      </span>
                      {stage && signal.recurring && (
                        <button
                          type="button"
                          onClick={() =>
                            stage(`在适合当前叙事节奏时，优先采用${length}的${unit}。`)
                          }
                        >
                          载入风格编辑框
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}
