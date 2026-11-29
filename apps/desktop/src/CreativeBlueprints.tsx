import { FormCard, ConfirmButton, useConfirmAction } from './ui/ConfirmPopover';
import { useEffect, useRef, useState } from 'react';
import type {
  Blueprint,
  BlueprintSummary,
  DirectionDisposition,
  DirectionInput,
  IntentInput,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

type Scope = { projectId: string; branchId: string };
const states = {
  DRAFT: '草稿',
  PROPOSED: '待选择',
  CONFIRMED: '已确认',
  SUPERSEDED: '已取代',
  ARCHIVED: '已归档',
};
const classes = { EXPLICIT: '明确意图', INFERRED: '推断', OPEN: '待澄清', CONSTRAINT: '约束' };
const dispositions = { AVAILABLE: '可选择', PARKED: '已暂存', REJECTED: '已拒绝' };
const newIntent = (): IntentInput => ({
  content: '',
  classification: 'EXPLICIT',
  source_text: '',
  confidence: 1,
});
const newDirection = (): DirectionInput => ({
  title: '',
  premise: '',
  potential: '',
  risks: [],
  questions: [],
  intent_ids: [],
});
const lines = (value: string) =>
  value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

function BlueprintHistory({ scope, head }: { scope: Scope; head: Blueprint }) {
  const [version, setVersion] = useState<Blueprint>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function read(revision: number) {
    setBusy(true);
    setError('');
    try {
      setVersion(
        await workspace('blueprint.readRevision', {
          ...scope,
          blueprintId: head.id,
          version: revision,
        }),
      );
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="story-history" aria-busy={busy}>
      <summary>蓝图历史 · 当前版本 {head.version}</summary>
      <div className="work-row">
        <button
          type="button"
          disabled={busy || version?.version === 1}
          onClick={() => void read((version?.version ?? head.version) - 1)}
        >
          上一个版本
        </button>
        {version && (
          <button
            type="button"
            disabled={busy || version.version >= head.version - 1}
            onClick={() => void read(version.version + 1)}
          >
            下一个版本
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {version && (
        <>
          <h3>
            版本 {version.version} · {states[version.status]}
          </h3>
          <label>
            原始创意
            <textarea readOnly rows={4} value={version.source_text} />
          </label>
          {!!version.intents.length && (
            <section aria-label="历史意图">
              <h4>意图</h4>
              <ul>
                {version.intents.map(({ id, input }) => (
                  <li key={id}>
                    <span className={`intent-badge intent-${input.classification}`}>
                      {classes[input.classification]}
                    </span>{' '}
                    {input.content}
                    {input.source_text && (
                      <>
                        {' '}
                        · <q>{input.source_text}</q>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {!!version.directions.length && (
            <section aria-label="历史方向">
              <h4>创作方向</h4>
              <ul>
                {version.directions.map(({ id, generation, disposition, input }) => (
                  <li key={id}>
                    <strong>{input.title}</strong> · 第 {generation} 轮 ·{' '}
                    {dispositions[disposition]}
                    {version.selected.includes(id) && ' · 已选入蓝图'}
                    <p>{input.premise}</p>
                    <p>{input.potential}</p>
                    {!!input.risks.length && <p>风险：{input.risks.join('；')}</p>}
                    {!!input.questions.length && <p>待确认：{input.questions.join('；')}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {version.confirmed_text && (
            <label>
              已确认内容
              <textarea readOnly rows={6} value={version.confirmed_text} />
            </label>
          )}
        </>
      )}
    </details>
  );
}

export function CreativeBlueprints({ scope, readOnly }: { scope: Scope; readOnly: boolean }) {
  const { confirmAction, renderConfirmation } = useConfirmAction();
  const { projectId, branchId } = scope;
  const [items, setItems] = useState<BlueprintSummary[]>([]);
  const [entry, setEntry] = useState<Blueprint>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [source, setSource] = useState('');
  const [intents, setIntents] = useState<IntentInput[]>([newIntent()]);
  const [directions, setDirections] = useState<DirectionInput[]>([newDirection(), newDirection()]);
  const [selected, setSelected] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [editingDirections, setEditingDirections] = useState(false);
  const pending = useRef<{ key: string; id: string } | null>(null);
  const previewRequest = useRef<AbortController | null>(null);
  const [previewModel, setPreviewModel] = useState('');
  const [replacementId, setReplacementId] = useState('');

  useEffect(() => {
    let mounted = true;
    void workspace('blueprint.list', { projectId, branchId })
      .then((list) => {
        if (mounted) setItems(list);
      })
      .catch((cause: unknown) => {
        if (mounted) setError(explain(cause));
      })
      .finally(() => {
        if (mounted) setBusy(false);
      });
    return () => {
      mounted = false;
      previewRequest.current?.abort();
    };
  }, [projectId, branchId]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  function open(item: Blueprint) {
    setEntry(item);
    setPreviewModel('');
    setReplacementId('');
    setIntents(item.intents.length ? item.intents.map(({ input }) => input) : [newIntent()]);
    const current = item.directions.filter(({ generation }) => generation === item.generation);
    setDirections(
      current.length ? current.map(({ input }) => input) : [newDirection(), newDirection()],
    );
    setEditingDirections(false);
    setSelected([]);
    setText('');
  }

  async function mutate(key: object, send: (commandId: string) => Promise<Blueprint>) {
    const fingerprint = JSON.stringify(key);
    if (pending.current?.key !== fingerprint)
      pending.current = { key: fingerprint, id: crypto.randomUUID() };
    const next = await send(pending.current.id);
    pending.current = null;
    open(next);
    setItems((list) => [next, ...list.filter(({ id }) => id !== next.id)]);
  }

  const target = entry ? { ...scope, blueprintId: entry.id, expected: entry.version } : undefined;
  const writeDisabled = busy || readOnly;
  const current =
    entry?.directions.filter(({ generation }) => generation === entry.generation) ?? [];
  const intentName = (id: string) =>
    entry?.intents.find((item) => item.id === id)?.input.content ?? id;
  const directionName = (id: string) =>
    entry?.directions.find((item) => item.id === id)?.input.title ?? id;
  const replacements = items.filter((item) => item.status === 'CONFIRMED' && item.id !== entry?.id);
  const replacement = replacements.find((item) => item.id === replacementId);
  const unsaved = Boolean(
    source.trim() ||
    text.trim() ||
    JSON.stringify(intents) !==
      JSON.stringify(
        entry?.intents.length ? entry.intents.map(({ input }) => input) : [newIntent()],
      ) ||
    JSON.stringify(directions) !==
      JSON.stringify(
        current.length ? current.map(({ input }) => input) : [newDirection(), newDirection()],
      ),
  );

  function suggest(kind: 'intents' | 'directions') {
    if (!target || writeDisabled) return;
    void run(async () => {
      const controller = new AbortController();
      previewRequest.current = controller;
      setPreviewModel('');
      try {
        const { jobId } = await workspace('blueprint.previewStart', { ...target, kind });
        for (let attempt = 0; attempt < 100 && !controller.signal.aborted; attempt++) {
          const result = await workspace('blueprint.previewPoll', { ...target, jobId });
          if (controller.signal.aborted) return;
          if (result.status === 'ready') {
            if (result.preview.kind === 'intents') setIntents(result.preview.items);
            else setDirections(result.preview.items);
            setPreviewModel(result.preview.trace.model);
            return;
          }
          await new Promise<void>((resolve) => window.setTimeout(resolve, 600));
        }
        if (!controller.signal.aborted) throw 'MODEL_UNAVAILABLE';
      } catch (cause) {
        if (!controller.signal.aborted) throw cause;
      } finally {
        if (previewRequest.current === controller) previewRequest.current = null;
      }
    });
  }

  return (
    <section
      aria-label="创意蓝图"
      className="blueprint-workspace"
      data-unsaved-work={unsaved || undefined}
    >
      {renderConfirmation(busy)}
      <h2>创意蓝图</h2>
      {error && <p role="alert">{error}</p>}
      {previewModel && <p role="status">模型建议，未保存：{previewModel}</p>}
      {busy && <p role="status">正在读取或保存蓝图…</p>}
      <div className="work-row">
        <label>
          打开蓝图{' '}
          <select
            value={entry?.id ?? ''}
            disabled={busy}
            onChange={(event) => {
              const blueprintId = event.currentTarget.value;
              if (!blueprintId) setEntry(undefined);
              else
                void run(async () =>
                  open(await workspace('blueprint.read', { ...scope, blueprintId })),
                );
            }}
          >
            <option value="">{items.length ? '新蓝图' : '暂无蓝图'}</option>
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {states[item.status]} ·{' '}
                {item.updated_at.replace(' ', 'T').slice(0, 16).replace('T', ' ')} ·{' '}
                {item.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
        {entry && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () =>
                open(await workspace('blueprint.read', { ...scope, blueprintId: entry.id })),
              )
            }
          >
            重新读取蓝图
          </button>
        )}
        {entry && target && !readOnly && entry.status !== 'ARCHIVED' && (
          <ConfirmButton
            disabled={busy}
            label={'归档蓝图'}
            message={'归档此蓝图？归档后只能查看，历史版本将保留。'}
            onConfirm={() => {
              void run(() =>
                mutate(['archive', target], (commandId) =>
                  workspace('blueprint.archive', { ...target, commandId, confirmed: true }),
                ),
              );
            }}
          />
        )}
      </div>
      {entry && entry.version > 1 && (
        <BlueprintHistory key={`${entry.id}:${entry.version}`} scope={scope} head={entry} />
      )}
      {!entry && !readOnly && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              await mutate(['create', source], (commandId) =>
                workspace('blueprint.create', { ...scope, commandId, sourceText: source }),
              );
              setSource('');
            });
          }}
        >
          <label>
            原始创意
            <textarea
              required
              maxLength={32768}
              rows={5}
              value={source}
              disabled={busy}
              onChange={(event) => setSource(event.currentTarget.value)}
            />
          </label>
          <button disabled={busy || !source.trim()}>创建蓝图草稿</button>
        </form>
      )}
      {entry && target && (
        <>
          <section>
            <h3>原始创意</h3>
            <p>
              {states[entry.status]} · 版本 {entry.version}
            </p>
            <pre>{entry.source_text}</pre>
          </section>
          {entry.status === 'DRAFT' && !readOnly ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run(() =>
                  mutate(['analyze', target, intents], (commandId) =>
                    workspace('blueprint.analyze', { ...target, commandId, intents }),
                  ),
                );
              }}
            >
              <h3>手动整理意图</h3>
              <button type="button" disabled={writeDisabled} onClick={() => suggest('intents')}>
                生成意图建议
              </button>
              {intents.map((item, index) => {
                const exact =
                  item.classification === 'EXPLICIT' || item.classification === 'CONSTRAINT';
                const change = (update: Partial<IntentInput>) =>
                  setIntents((all) =>
                    all.map((value, i) => (i === index ? { ...value, ...update } : value)),
                  );
                return (
                  <FormCard
                    heading={
                      <>
                        意图 {index + 1} ·{' '}
                        <span className={`intent-badge intent-${item.classification}`}>
                          {classes[item.classification]}
                        </span>
                      </>
                    }
                    key={index}
                    className={`intent-fieldset intent-${item.classification}`}
                  >
                    <label>
                      分类
                      <select
                        disabled={writeDisabled}
                        value={item.classification}
                        onChange={(event) => {
                          const classification = event.currentTarget
                            .value as IntentInput['classification'];
                          const verbatim =
                            classification === 'EXPLICIT' || classification === 'CONSTRAINT';
                          change({
                            classification,
                            ...(verbatim
                              ? { content: item.source_text, confidence: 1 }
                              : { confidence: 0.5 }),
                          });
                        }}
                      >
                        {Object.entries(classes).map(([key, label]) => (
                          <option disabled={writeDisabled} key={key} value={key}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      原文摘录
                      <textarea
                        disabled={writeDisabled}
                        rows={2}
                        required
                        maxLength={8192}
                        value={item.source_text}
                        onChange={(event) => {
                          const source_text = event.currentTarget.value;
                          change({ source_text, ...(exact ? { content: source_text } : {}) });
                        }}
                      />
                    </label>
                    {!exact && (
                      <label>
                        推断或问题
                        <textarea
                          disabled={writeDisabled}
                          rows={2}
                          required
                          maxLength={8192}
                          value={item.content}
                          onChange={(event) => change({ content: event.currentTarget.value })}
                        />
                      </label>
                    )}
                    <button
                      type="button"
                      disabled={writeDisabled || intents.length < 2}
                      onClick={() => setIntents((all) => all.filter((_, i) => i !== index))}
                    >
                      移除此条意图
                    </button>
                  </FormCard>
                );
              })}
              <div className="work-row">
                <button
                  type="button"
                  disabled={writeDisabled || intents.length >= 64}
                  onClick={() => setIntents([...intents, newIntent()])}
                >
                  添加意图
                </button>
                <button disabled={writeDisabled}>保存意图分类</button>
              </div>
            </form>
          ) : (
            entry.intents.length > 0 && (
              <section>
                <h3>意图与原文依据</h3>
                <dl>
                  {entry.intents.map(({ id, input }) => (
                    <div key={id} className="intent-item-row">
                      <dt>
                        <span className={`intent-badge intent-${input.classification}`}>
                          {classes[input.classification]}
                        </span>{' '}
                        {input.content}
                      </dt>
                      <dd>原文依据：{input.source_text}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )
          )}
          {!readOnly &&
            ((entry.status === 'DRAFT' && entry.intents.length > 0) ||
              (entry.status === 'PROPOSED' && editingDirections)) && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const candidates = directions.map((item) => ({
                    ...item,
                    risks: lines(item.risks.join('\n')),
                    questions: lines(item.questions.join('\n')),
                  }));
                  void run(() =>
                    mutate(['propose', target, candidates], (commandId) =>
                      workspace('blueprint.propose', {
                        ...target,
                        commandId,
                        directions: candidates,
                      }),
                    ),
                  );
                }}
              >
                <h3>{entry.status === 'PROPOSED' ? '编辑或重生成方向候选' : '手动整理方向'}</h3>
                <div className="work-row">
                  <button
                    type="button"
                    disabled={writeDisabled}
                    onClick={() => suggest('directions')}
                  >
                    {entry.status === 'PROPOSED' ? '重新生成方向建议' : '生成方向建议'}
                  </button>
                  {entry.status === 'PROPOSED' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setDirections(
                          current.length
                            ? current.map(({ input }) => input)
                            : [newDirection(), newDirection()],
                        );
                        setEditingDirections(false);
                      }}
                    >
                      取消修改
                    </button>
                  )}
                </div>
                {directions.map((item, index) => {
                  const change = (update: Partial<DirectionInput>) =>
                    setDirections((all) =>
                      all.map((value, i) => (i === index ? { ...value, ...update } : value)),
                    );
                  return (
                    <FormCard heading={<>方向 {index + 1}</>} key={index}>
                      <label>
                        方向名称
                        <input
                          disabled={writeDisabled}
                          required
                          maxLength={160}
                          value={item.title}
                          onChange={(event) => change({ title: event.currentTarget.value })}
                        />
                      </label>
                      <label>
                        核心设想
                        <textarea
                          disabled={writeDisabled}
                          required
                          maxLength={8192}
                          rows={2}
                          value={item.premise}
                          onChange={(event) => change({ premise: event.currentTarget.value })}
                        />
                      </label>
                      <label>
                        叙事潜力
                        <textarea
                          disabled={writeDisabled}
                          required
                          maxLength={8192}
                          rows={2}
                          value={item.potential}
                          onChange={(event) => change({ potential: event.currentTarget.value })}
                        />
                      </label>
                      <label>
                        主要风险
                        <textarea
                          disabled={writeDisabled}
                          required
                          rows={2}
                          value={item.risks.join('\n')}
                          onChange={(event) =>
                            change({ risks: event.currentTarget.value.split('\n') })
                          }
                        />
                      </label>
                      <label>
                        待确认问题
                        <textarea
                          disabled={writeDisabled}
                          rows={2}
                          value={item.questions.join('\n')}
                          onChange={(event) =>
                            change({ questions: event.currentTarget.value.split('\n') })
                          }
                        />
                      </label>
                      <div className="blueprint-choices" role="group" aria-label="关联意图">
                        {entry.intents.map(({ id, input }) => (
                          <label key={id}>
                            <input
                              disabled={writeDisabled}
                              type="checkbox"
                              checked={item.intent_ids.includes(id)}
                              onChange={(event) =>
                                change({
                                  intent_ids: event.currentTarget.checked
                                    ? [...item.intent_ids, id]
                                    : item.intent_ids.filter((value) => value !== id),
                                })
                              }
                            />{' '}
                            <span className={`intent-badge intent-${input.classification}`}>
                              {classes[input.classification]}
                            </span>{' '}
                            {input.content}
                          </label>
                        ))}
                      </div>
                      {index >= 2 && (
                        <button
                          disabled={writeDisabled}
                          type="button"
                          onClick={() => setDirections((all) => all.filter((_, i) => i !== index))}
                        >
                          移除此方向
                        </button>
                      )}
                    </FormCard>
                  );
                })}
                <div className="work-row">
                  <button
                    type="button"
                    disabled={writeDisabled || directions.length >= 4}
                    onClick={() => setDirections([...directions, newDirection()])}
                  >
                    添加方向
                  </button>
                  <button
                    disabled={
                      writeDisabled ||
                      directions.some(
                        (item) =>
                          !item.intent_ids.length || !item.risks.some((risk) => risk.trim()),
                      )
                    }
                  >
                    保存方向候选
                  </button>
                </div>
              </form>
            )}
          {entry.status === 'PROPOSED' && !editingDirections && (
            <section>
              <div className="work-row">
                <h3>方向候选（第 {entry.generation} 轮）</h3>
                {!readOnly && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setEditingDirections(true)}
                    >
                      修改方向候选
                    </button>
                    <button
                      type="button"
                      disabled={writeDisabled}
                      onClick={() => {
                        setEditingDirections(true);
                        suggest('directions');
                      }}
                    >
                      重新生成方向
                    </button>
                  </>
                )}
              </div>
              <ol className="blueprint-directions">
                {current.map((item) => (
                  <li key={item.id}>
                    <h4>{item.input.title}</h4>
                    <p>{dispositions[item.disposition]}</p>
                    <dl>
                      <dt>核心设想</dt>
                      <dd>{item.input.premise}</dd>
                      <dt>叙事潜力</dt>
                      <dd>{item.input.potential}</dd>
                      <dt>主要风险</dt>
                      <dd>{item.input.risks.join('；')}</dd>
                      {item.input.questions.length > 0 && (
                        <>
                          <dt>待确认问题</dt>
                          <dd>{item.input.questions.join('；')}</dd>
                        </>
                      )}
                      <dt>关联意图</dt>
                      <dd>{item.input.intent_ids.map(intentName).join('；')}</dd>
                    </dl>
                    {!readOnly && item.disposition !== 'REJECTED' && (
                      <div className="work-row">
                        {item.disposition === 'AVAILABLE' && (
                          <label>
                            <input
                              type="checkbox"
                              disabled={busy}
                              checked={selected.includes(item.id)}
                              onChange={(event) =>
                                setSelected(
                                  event.currentTarget.checked
                                    ? [...selected, item.id]
                                    : selected.filter((id) => id !== item.id),
                                )
                              }
                            />{' '}
                            选择此方向
                          </label>
                        )}
                        {(item.disposition === 'AVAILABLE'
                          ? (['PARKED', 'REJECTED'] as const)
                          : (['AVAILABLE', 'REJECTED'] as const)
                        ).map((disposition: DirectionDisposition) => (
                          <button
                            type="button"
                            key={disposition}
                            disabled={busy}
                            onClick={() =>
                              void run(() =>
                                mutate(['disposition', target, item.id, disposition], (commandId) =>
                                  workspace('blueprint.disposition', {
                                    ...target,
                                    commandId,
                                    directionId: item.id,
                                    disposition,
                                  }),
                                ),
                              )
                            }
                          >
                            {disposition === 'PARKED'
                              ? '暂存'
                              : disposition === 'AVAILABLE'
                                ? '恢复候选'
                                : '拒绝'}
                          </button>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
              {!readOnly && (
                <form onSubmit={(event) => event.preventDefault()}>
                  <div className="work-row">
                    <span className="workbench-pill">
                      已选 {selected.length} 个方向{selected.length > 1 ? '（将组合确认）' : ''}
                    </span>
                    <button
                      type="button"
                      disabled={busy || !selected.length}
                      onClick={() => {
                        const chosen = current.filter((item) => selected.includes(item.id));
                        const composed = chosen
                          .map(
                            (item) =>
                              `【${item.input.title}】\n核心设想：${item.input.premise}\n叙事潜力：${item.input.potential}` +
                              (item.input.questions.length
                                ? `\n待确认：${item.input.questions.join('；')}`
                                : ''),
                          )
                          .join('\n\n');

                        confirmAction(
                          Boolean(text.trim()),
                          '用所选方向组合内容覆盖当前确认正文？',
                          () => {
                            setText(composed);
                          },
                          '确认替换',
                        );
                      }}
                    >
                      按所选方向填充确认正文
                    </button>
                  </div>
                  <label>
                    作者确认正文
                    <textarea
                      required
                      rows={5}
                      maxLength={32768}
                      value={text}
                      disabled={busy}
                      onChange={(event) => setText(event.currentTarget.value)}
                    />
                  </label>
                  <ConfirmButton
                    disabled={busy || !selected.length || !text.trim()}
                    label={'确认所选方向'}
                    message={'确认此创意蓝图？这不会修改正史。'}
                    onConfirm={() => {
                      void run(() =>
                        mutate(['confirm', target, selected, text], (commandId) =>
                          workspace('blueprint.confirm', {
                            ...target,
                            commandId,
                            selected,
                            text,
                            confirmed: true,
                          }),
                        ),
                      );
                    }}
                  />
                </form>
              )}
            </section>
          )}
          {entry.confirmed_text && (
            <section className="blueprint-confirmed">
              <h3>作者确认的蓝图</h3>
              <p className="workbench-editor-footer">
                版本 {entry.version} · 第 {entry.generation} 轮方向
                {entry.confirmed_at
                  ? ` · 确认于 ${new Date(entry.confirmed_at).toLocaleString()}`
                  : ''}
              </p>
              <pre>{entry.confirmed_text}</pre>
              {entry.replacement && (
                <p>
                  替代蓝图：{entry.replacement.id.slice(0, 8)} · 版本 {entry.replacement.version}
                </p>
              )}
              <p>所选方向：{entry.selected.map(directionName).join('、')}</p>
              <h4>意图确认溯源（锚点）</h4>
              <ul>
                {entry.anchors.map((anchor) => {
                  const found = entry.intents.find((item) => item.id === anchor.intent_id);
                  return (
                    <li key={anchor.id}>
                      {found && (
                        <span className={`intent-badge intent-${found.input.classification}`}>
                          {classes[found.input.classification]}
                        </span>
                      )}{' '}
                      {intentName(anchor.intent_id)}
                      {found?.input.source_text && (
                        <>
                          （原文：<q>{found.input.source_text}</q>）
                        </>
                      )}
                      {anchor.direction_ids.length > 0 &&
                        ` → ${anchor.direction_ids.map(directionName).join('、')}`}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {entry.status === 'CONFIRMED' && !readOnly && replacements.length > 0 && (
            <div className="work-row">
              <label>
                替代蓝图{' '}
                <select
                  value={replacementId}
                  disabled={busy}
                  onChange={(event) => setReplacementId(event.currentTarget.value)}
                >
                  <option value="">选择已确认的蓝图</option>
                  {replacements.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.id.slice(0, 8)} · 版本 {item.version} · {item.updated_at.slice(0, 10)}
                    </option>
                  ))}
                </select>
              </label>
              <ConfirmButton
                disabled={busy || !replacement}
                label={'确认取代'}
                message={'用所选蓝图取代当前蓝图？旧蓝图会保留。'}
                onConfirm={() => {
                  if (!replacement) return;
                  const next = {
                    replacementId: replacement.id,
                    replacementVersion: replacement.version,
                  };
                  void run(() =>
                    mutate(['supersede', target, next], (commandId) =>
                      workspace('blueprint.supersede', {
                        ...target,
                        ...next,
                        commandId,
                        confirmed: true,
                      }),
                    ),
                  );
                }}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
