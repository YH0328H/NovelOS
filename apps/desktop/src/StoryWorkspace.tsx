import { FormCard, useConfirmAction } from './ui/ConfirmPopover';
import { useEffect, useRef, useState } from 'react';
import type {
  Asset,
  StoryConnection,
  StoryConnections,
  StoryDraft,
  StoryDraftRevision,
  StoryKind,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';
import { ChapterWriter } from './ChapterWriter';
import { EntityCanon } from './EntityCanon';
import { LinkedMediaPreview } from './BranchMedia';
import { ManuscriptImport } from './ManuscriptImport';
import { Layers, List, Plus, RefreshCw, ShieldAlert } from './ui/icons';
import { analyzeTimelineConflicts, classifyForeshadowing } from './ui/narrative-diagnostics';

type Scope = { projectId: string; branchId: string };
type LinkRule = { name: string; kind: StoryKind; min: number; max: number };
const kinds: Record<StoryKind, string> = {
  character: '人物',
  character_relationship: '人物关系',
  world_entity: '世界实体',
  story_arc: '故事线',
  chapter: '章节',
  narrative_event: '时间线事件',
  story_fact: '事实账本',
  foreshadowing: '伏笔',
};
const rules: Partial<Record<StoryKind, Record<string, LinkRule>>> = {
  character_relationship: { characters: { name: '关联人物', kind: 'character', min: 2, max: 2 } },
  story_arc: { characters: { name: '关联人物', kind: 'character', min: 0, max: 32 } },
  chapter: {
    arc: { name: '所属故事线', kind: 'story_arc', min: 0, max: 1 },
    viewpoint: { name: '视角人物', kind: 'character', min: 0, max: 1 },
    facts: { name: '引用事实', kind: 'story_fact', min: 0, max: 32 },
    events: { name: '引用时间线事件', kind: 'narrative_event', min: 0, max: 16 },
  },
  story_fact: { known_by: { name: '已知此事实的人物', kind: 'character', min: 0, max: 32 } },
  foreshadowing: {
    planted: { name: '埋设章节', kind: 'chapter', min: 1, max: 1 },
    payoff: { name: '回收章节', kind: 'chapter', min: 0, max: 1 },
  },
  narrative_event: {
    participants: { name: '参与人物', kind: 'character', min: 0, max: 32 },
    location: { name: '地点', kind: 'world_entity', min: 0, max: 1 },
    chapter: { name: '关联章节', kind: 'chapter', min: 0, max: 1 },
  },
};
const ordered = (kind: StoryKind) => kind === 'chapter' || kind === 'narrative_event';
const empty = (kind: StoryKind): StoryDraft => ({
  kind,
  title: '',
  notes: '',
  order: ordered(kind) ? 1 : null,
  references: {},
});

const connectionPages: Record<StoryKind, string> = {
  character: 'characters',
  character_relationship: 'characters',
  world_entity: 'world',
  story_arc: 'plot',
  chapter: 'writing',
  narrative_event: 'timeline',
  story_fact: 'plot',
  foreshadowing: 'plot',
};

function StoryRelations({
  scope,
  record,
  leave,
}: {
  scope: Scope;
  record: StoryDraftRevision;
  leave: (action: () => void) => void;
}) {
  const [graph, setGraph] = useState<StoryConnections>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function load(after: string | null) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await workspace('story.connections', { ...scope, id: record.id, after });
      if (result.version !== record.version) throw 'CONFLICT';
      setGraph((previous) =>
        after && previous
          ? {
              ...result,
              outgoing: previous.outgoing,
              incoming: [...previous.incoming, ...result.incoming],
            }
          : result,
      );
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  function edges(items: StoryConnection[], incoming: boolean) {
    if (!items.length) return <p>无</p>;
    return (
      <ul>
        {items.map((item) => (
          <li key={`${item.id}:${item.role}`}>
            <a
              href={`#/${connectionPages[item.kind]}?id=${item.id}&version=${item.version}`}
              onClick={(event) => {
                if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                const href = event.currentTarget.href;
                event.preventDefault();
                leave(() => {
                  window.location.href = href;
                });
              }}
            >
              {item.title}
            </a>
            {' · '}
            {rules[incoming ? item.kind : record.kind]?.[item.role]?.name ?? item.role}
            {' · '}
            {kinds[item.kind]}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <details
      className="story-history"
      aria-busy={busy}
      onToggle={(event) => {
        if (event.currentTarget.open && !graph && !error) void load(null);
      }}
    >
      <summary>档案关联（草稿）</summary>
      {busy && <p role="status">正在读取关联…</p>}
      {error && <p role="alert">{error}</p>}
      {(graph || error) && (
        <button type="button" disabled={busy} onClick={() => void load(null)}>
          刷新关联
        </button>
      )}
      {graph && (
        <>
          <h3>此档案引用</h3>
          {edges(graph.outgoing, false)}
          <h3>引用此档案</h3>
          {edges(graph.incoming, true)}
          {graph.next && (
            <button type="button" disabled={busy} onClick={() => void load(graph.next)}>
              加载更多引用
            </button>
          )}
        </>
      )}
    </details>
  );
}

export function StoryWorkspace({
  scope,
  readOnly,
  chaptersOnly = false,
  target,
  workflowId,
  allowedKinds,
  heading,
}: {
  scope: Scope;
  readOnly: boolean;
  chaptersOnly?: boolean;
  target?: { id: string; version: number };
  workflowId?: string;
  allowedKinds?: readonly StoryKind[];
  heading?: string;
}) {
  const { projectId, branchId } = scope;
  const [records, setRecords] = useState<StoryDraftRevision[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const initialKind = chaptersOnly ? 'chapter' : (allowedKinds?.[0] ?? 'character');
  const title = heading ?? (chaptersOnly ? '写作工作台' : '故事档案');
  const [category, setCategory] = useState<StoryKind>(initialKind);
  const [current, setCurrent] = useState<StoryDraftRevision>();
  const [draft, setDraft] = useState<StoryDraft>(() => empty(initialKind));
  const [previous, setPrevious] = useState<StoryDraftRevision>();
  const [revision, setRevision] = useState(1);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [railTab, setRailTab] = useState<'chapters' | 'arcs'>('chapters');
  const [viewMode, setViewMode] = useState<'list' | 'board'>('list');
  const [arcs, setArcs] = useState<StoryDraftRevision[]>([]);
  const [arcsLoaded, setArcsLoaded] = useState(false);
  const [arcFilter, setArcFilter] = useState('');
  const pending = useRef<{ fingerprint: string; commandId: string } | null>(null);
  const editor = useRef<HTMLElement>(null);
  const open = (item?: StoryDraftRevision, kind = category) => {
    setCurrent(item);
    setDraft(
      item
        ? {
            kind: item.kind,
            title: item.title,
            notes: item.notes,
            order: item.order,
            references: item.references,
          }
        : empty(kind),
    );
    setPrevious(undefined);
    setRevision(Math.max(1, (item?.version ?? 1) - 1));
    setError('');
    setNotice('');
  };

  useEffect(() => {
    let mounted = true;
    void workspace('story.listKind', { projectId, branchId, kind: initialKind, after: null })
      .then(({ items, next }) => {
        if (!mounted) return;
        setRecords(items);
        setCursor(next);
      })
      .catch((cause: unknown) => {
        if (mounted) setError(explain(cause));
      })
      .finally(() => {
        if (mounted) setBusy(false);
      });
    return () => {
      mounted = false;
    };
  }, [projectId, branchId, initialKind]);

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

  async function load(after: string | null, kind = category) {
    const { items, next } = await workspace('story.listKind', { ...scope, kind, after });
    setRecords((all) =>
      after ? [...all.filter((item) => !items.some(({ id }) => id === item.id)), ...items] : items,
    );
    setCursor(next);
  }

  useEffect(() => {
    if (!chaptersOnly) return;
    let mounted = true;
    void workspace('story.listKind', { projectId, branchId, kind: 'story_arc', after: null })
      .then(({ items }) => {
        if (mounted) {
          setArcs(items);
          setArcsLoaded(true);
        }
      })
      .catch(() => {
        if (mounted) setArcsLoaded(true);
      });
    return () => {
      mounted = false;
    };
  }, [projectId, branchId, chaptersOnly]);

  const links = Object.entries(rules[draft.kind] ?? {});
  const visible = records
    .filter((item) => item.kind === category)
    .filter(
      (item) => !chaptersOnly || !arcFilter || (item.references.arc ?? []).includes(arcFilter),
    )
    .sort(
      (a, b) => (a.order ?? -1) - (b.order ?? -1) || (a.id < b.id ? -1 : a.id === b.id ? 0 : 1),
    );
  const valid =
    draft.title.trim() &&
    (!(draft.kind === 'story_fact' || draft.kind === 'foreshadowing') || draft.notes.trim()) &&
    (!ordered(draft.kind) || draft.order !== null) &&
    links.every(([key, rule]) => (draft.references[key]?.length ?? 0) >= rule.min);
  const changed = current
    ? JSON.stringify(draft) !==
      JSON.stringify({
        kind: current.kind,
        title: current.title,
        notes: current.notes,
        order: current.order,
        references: current.references,
      })
    : Boolean(
        draft.title || draft.notes || Object.values(draft.references).some((ids) => ids.length),
      );
  const { confirmAction, renderConfirmation } = useConfirmAction();
  const leave = (action: () => void) =>
    confirmAction(
      changed || Boolean(editor.current?.querySelector('[data-unsaved-work]')),
      '放弃当前未保存的档案或正文编辑？',
      action,
    );
  const targetKey = target ? `${target.id}:${target.version}` : '';
  const handledTarget = useRef('');
  useEffect(() => {
    if (!targetKey) {
      handledTarget.current = '';
      return;
    }
    if (!target || busy || handledTarget.current === targetKey) return;
    handledTarget.current = targetKey;
    leave(
      () =>
        void run(async () => {
          const item = await workspace('story.head', { ...scope, id: target.id });
          if (chaptersOnly && item.kind !== 'chapter') throw 'NOT_FOUND';
          if (allowedKinds && !allowedKinds.includes(item.kind)) throw 'NOT_FOUND';
          const historical =
            target.version !== item.version
              ? await workspace('story.read', { ...scope, id: target.id, version: target.version })
              : undefined;
          if (category !== item.kind) await load(null, item.kind);
          setCategory(item.kind);
          open(item, item.kind);
          if (historical) {
            setPrevious(historical);
            setRevision(historical.version);
          }
        }),
    );
  }, [targetKey, busy]);
  const select = (item?: StoryDraftRevision, kind = category) => {
    leave(() => {
      setCategory(kind);
      open(item, kind);
      if (kind !== category) {
        setRecords([]);
        setCursor(null);
        void run(() => load(null, kind));
      }
    });
  };

  const supportsBoard = !chaptersOnly && (allowedKinds?.includes('story_arc') ?? false);
  const timelineConflicts =
    !chaptersOnly && category === 'narrative_event' ? analyzeTimelineConflicts(records) : [];

  return (
    <section
      ref={editor}
      data-unsaved-work={changed || undefined}
      className="story-workspace"
      aria-label={title}
    >
      {renderConfirmation(busy)}
      {!chaptersOnly && (
        <header className="story-toolbar">
          <div className="work-row">
            <h2 style={{ margin: 0, fontSize: 15.5, fontWeight: 600 }}>{title}</h2>
            <span className="workbench-pill" role="status">
              {busy ? '同步中…' : notice || (readOnly ? '只读' : '分支草稿 · 不属于正史')}
            </span>
          </div>
          <div className="work-row">
            <nav
              className="spatial-segmented"
              aria-label="档案类型"
              hidden={allowedKinds?.length === 1}
            >
              {(Object.entries(kinds) as [StoryKind, string][])
                .filter(([kind]) => !allowedKinds || allowedKinds.includes(kind))
                .map(([kind, name]) => (
                  <button
                    type="button"
                    key={kind}
                    aria-pressed={category === kind}
                    disabled={busy}
                    onClick={() => {
                      if (category !== kind) select(undefined, kind);
                    }}
                  >
                    {name}
                  </button>
                ))}
            </nav>
            {supportsBoard && (
              <div className="spatial-segmented" role="group" aria-label="剧情视图切换">
                <button
                  type="button"
                  aria-pressed={viewMode === 'list'}
                  onClick={() => setViewMode('list')}
                >
                  <List size={13} strokeWidth={1.6} aria-hidden="true" />
                  <span>列表</span>
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === 'board'}
                  onClick={() => setViewMode('board')}
                >
                  <Layers size={13} strokeWidth={1.6} aria-hidden="true" />
                  <span>看板</span>
                </button>
              </div>
            )}
            <button
              type="button"
              className="icon-btn"
              disabled={busy}
              aria-label="刷新列表"
              title="刷新列表"
              onClick={() => void run(() => load(null))}
            >
              <RefreshCw size={13} strokeWidth={1.6} aria-hidden="true" />
            </button>
            {!readOnly && (
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={() => select()}
              >
                <Plus size={13} strokeWidth={1.6} aria-hidden="true" />
                <span>新建{kinds[category]}</span>
              </button>
            )}
          </div>
        </header>
      )}
      {error && <p role="alert">{error}</p>}
      {timelineConflicts.length > 0 && (
        <section className="workbench-locate-banner" aria-label="时间线时空冲突检测">
          <div className="work-row">
            <ShieldAlert size={14} strokeWidth={1.6} aria-hidden="true" />
            <strong>时空一致性只读诊断（{timelineConflicts.length} 项提示）</strong>
            <span className="work-note">点击条目定位修正，所有正式变更仍须走审批提案</span>
          </div>
          <ul className="work-list">
            {timelineConflicts.map((c) => (
              <li key={c.id} style={{ justifyContent: 'space-between' }}>
                <span>{c.message}</span>
                {c.eventIds[0] && (
                  <button
                    type="button"
                    onClick={() => {
                      const found = records.find((r) => r.id === c.eventIds[0]);
                      if (found) select(found);
                    }}
                  >
                    定位事件
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {chaptersOnly && (
        <div className="story-import-bar">
          <ManuscriptImport
            scope={scope}
            readOnly={readOnly}
            onImported={() => void run(() => load(null))}
          />
        </div>
      )}
      {supportsBoard && viewMode === 'board' && (
        <div className="kanban-grid" aria-label="剧情状态看板">
          {(
            [
              ['ordered', '已排序编排', visible.filter((item) => item.order !== null)],
              [
                'linked',
                '已关联实体/章节',
                visible.filter(
                  (item) =>
                    item.order === null &&
                    Object.values(item.references).some((ids) => ids.length > 0),
                ),
              ],
              [
                'inbox',
                '待梳理草稿',
                visible.filter(
                  (item) =>
                    item.order === null &&
                    !Object.values(item.references).some((ids) => ids.length > 0),
                ),
              ],
            ] as const
          ).map(([colKey, colLabel, items]) => (
            <section key={colKey} className="kanban-column">
              <header className="kanban-column-head">
                <span>{colLabel}</span>
                <span className="neural-stat-mono">{items.length}</span>
              </header>
              {items.length === 0 ? (
                <p className="work-note" style={{ margin: '6px 2px' }}>
                  暂无条目
                </p>
              ) : (
                items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="kanban-card"
                    aria-pressed={current?.id === item.id}
                    onClick={() => {
                      if (current?.id !== item.id) select(item);
                      setViewMode('list');
                    }}
                  >
                    <strong style={{ fontSize: 13 }}>
                      {item.order === null ? '' : `#${item.order} · `}
                      {item.title}
                    </strong>
                    {item.notes && (
                      <span className="work-note">
                        {item.notes.slice(0, 72)}
                        {item.notes.length > 72 ? '…' : ''}
                      </span>
                    )}
                    <span className="neural-stat-mono">
                      {kinds[item.kind]} · v{item.version}
                      {item.kind === 'foreshadowing'
                        ? ` · ${classifyForeshadowing(item).label}`
                        : ''}
                    </span>
                  </button>
                ))
              )}
            </section>
          ))}
        </div>
      )}
      <div
        className={chaptersOnly ? 'writing-workbench' : 'story-columns'}
        hidden={supportsBoard && viewMode === 'board'}
      >
        <div className={chaptersOnly ? 'workbench-left' : 'story-rail'}>
          {chaptersOnly && (
            <div className="workbench-tabs" role="tablist" aria-label="章节与大纲导航">
              <button
                type="button"
                role="tab"
                aria-selected={railTab === 'chapters'}
                className={railTab === 'chapters' ? 'workbench-tab active' : 'workbench-tab'}
                onClick={() => setRailTab('chapters')}
              >
                章节列表
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={railTab === 'arcs'}
                className={railTab === 'arcs' ? 'workbench-tab active' : 'workbench-tab'}
                onClick={() => setRailTab('arcs')}
              >
                故事线/大纲
              </button>
            </div>
          )}
          {chaptersOnly && railTab === 'arcs' ? (
            <div className="story-history">
              <div className="work-row" style={{ justifyContent: 'space-between' }}>
                <h3 style={{ margin: 0, fontSize: 13 }}>故事线与大纲</h3>
                {arcFilter && (
                  <button type="button" onClick={() => setArcFilter('')}>
                    全部章节
                  </button>
                )}
              </div>
              {!arcsLoaded ? (
                <p role="status">正在读取故事线…</p>
              ) : arcs.length === 0 ? (
                <p className="work-note">暂无故事线。可在「剧情工作室」创建并关联到章节。</p>
              ) : (
                <ul className="story-records">
                  {arcs.map((arc) => (
                    <li key={arc.id}>
                      <button
                        type="button"
                        aria-pressed={arcFilter === arc.id}
                        onClick={() => {
                          setArcFilter((prev) => (prev === arc.id ? '' : arc.id));
                          setRailTab('chapters');
                        }}
                      >
                        <span>{arc.title}</span>
                        <small>v{arc.version}</small>
                      </button>
                      {arc.notes && <p className="work-note">{arc.notes}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <>
              <div className="work-row" style={{ justifyContent: 'space-between' }}>
                <h3 style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                  {kinds[category]}（{visible.length}）
                </h3>
                {chaptersOnly && !readOnly && (
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy}
                    onClick={() => select()}
                  >
                    <Plus size={12} strokeWidth={1.6} aria-hidden="true" />
                    <span>新建章节</span>
                  </button>
                )}
              </div>
              {chaptersOnly && arcFilter && (
                <div className="work-row">
                  <span className="workbench-pill">
                    故事线：
                    {arcs.find((item) => item.id === arcFilter)?.title ?? arcFilter.slice(0, 8)}
                  </span>
                  <button type="button" onClick={() => setArcFilter('')}>
                    清除
                  </button>
                </div>
              )}
              {visible.length === 0 && !busy && (
                <p className="work-note">
                  {error
                    ? '未能载入档案。'
                    : arcFilter
                      ? '该故事线下暂无关联章节。'
                      : '暂无此类型档案。'}
                </p>
              )}
              <ul className="story-records">
                {visible.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      aria-pressed={current?.id === item.id}
                      disabled={busy}
                      onClick={() => {
                        if (current?.id !== item.id) select(item);
                      }}
                    >
                      <span className="story-record-title">
                        {item.order === null ? '' : `${item.order} · `}
                        {item.title}
                      </span>
                      <small className="neural-stat-mono">v{item.version}</small>
                    </button>
                  </li>
                ))}
              </ul>
              {cursor && (
                <button type="button" disabled={busy} onClick={() => void run(() => load(cursor))}>
                  载入更多档案
                </button>
              )}
            </>
          )}
        </div>
        {(!readOnly || current) &&
          (chaptersOnly && current?.kind === 'chapter' ? (
            <ChapterWriter
              key={`${current.id}:${current.version}`}
              target={{ ...scope, id: current.id, version: current.version }}
              title={current.title}
              readOnly={readOnly}
              workflowId={workflowId}
              metaSlot={
                <details className="story-history" open={changed || undefined}>
                  <summary>
                    章节档案与关联设置 · 版本 {current.version}
                    {changed ? '（有未保存修改）' : ''}
                  </summary>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (readOnly || !valid) return;
                      void run(async () => {
                        const request = {
                          ...scope,
                          id: current.id,
                          expected: current.version,
                          draft,
                        };
                        const fingerprint = JSON.stringify(request);
                        if (pending.current?.fingerprint !== fingerprint)
                          pending.current = { fingerprint, commandId: crypto.randomUUID() };
                        const item = await workspace('story.save', {
                          ...request,
                          commandId: pending.current.commandId,
                        });
                        pending.current = null;
                        open(item);
                        setRecords([]);
                        setCursor(null);
                        try {
                          await load(null);
                        } finally {
                          setNotice(`已保存版本 ${item.version}`);
                        }
                      });
                    }}
                  >
                    <FormCard heading="档案信息">
                      <label>
                        档案名称
                        <input
                          disabled={busy || readOnly}
                          name="story-title"
                          required
                          maxLength={120}
                          value={draft.title}
                          onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                        />
                      </label>
                      <label>
                        叙事顺序
                        <input
                          disabled={busy || readOnly}
                          name="story-order"
                          type="number"
                          min={0}
                          max={1000000}
                          step={1}
                          required
                          value={draft.order ?? ''}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              order: event.target.value === '' ? null : event.target.valueAsNumber,
                            })
                          }
                        />
                      </label>
                      <label>
                        章节大纲与笔记
                        <textarea
                          disabled={busy || readOnly}
                          name="story-notes"
                          rows={4}
                          maxLength={8192}
                          value={draft.notes}
                          onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                        />
                      </label>
                    </FormCard>
                    {links.map(([key, rule]) => {
                      const chosen = draft.references[key] ?? [];
                      const update = (ids: string[]) =>
                        setDraft((value) => {
                          const references = { ...value.references };
                          if (ids.length) references[key] = ids;
                          else delete references[key];
                          return { ...value, references };
                        });
                      return (
                        <StoryLinkPicker
                          key={`${projectId}:${branchId}:${current.id}:${key}`}
                          scope={scope}
                          rule={rule}
                          ids={chosen}
                          disabled={busy}
                          onChange={readOnly ? undefined : update}
                        />
                      );
                    })}
                    <StoryMedia
                      key={current.id}
                      scope={scope}
                      links={draft.references.media ?? []}
                      disabled={busy}
                      onChange={
                        readOnly
                          ? undefined
                          : (ids) =>
                              setDraft((value) => {
                                const references = { ...value.references };
                                if (ids.length) references.media = ids;
                                else delete references.media;
                                return { ...value, references };
                              })
                      }
                    />
                    {!readOnly && (
                      <button disabled={busy || !valid || !changed}>保存章节档案</button>
                    )}
                  </form>
                  <StoryRelations
                    key={`${current.id}:${current.version}`}
                    scope={scope}
                    record={current}
                    leave={leave}
                  />
                </details>
              }
            />
          ) : (
            <div>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (readOnly || !valid) return;
                  void run(async () => {
                    const request = {
                      ...scope,
                      id: current?.id ?? null,
                      expected: current?.version ?? 0,
                      draft,
                    };
                    const fingerprint = JSON.stringify(request);
                    if (pending.current?.fingerprint !== fingerprint)
                      pending.current = { fingerprint, commandId: crypto.randomUUID() };
                    const item = await workspace('story.save', {
                      ...request,
                      commandId: pending.current.commandId,
                    });
                    pending.current = null;
                    open(item);
                    setRecords([]);
                    setCursor(null);
                    try {
                      await load(null);
                    } finally {
                      setNotice(`已保存版本 ${item.version}`);
                    }
                  });
                }}
              >
                <h3>
                  {current
                    ? `${kinds[current.kind]}档案 · 版本 ${current.version}`
                    : `新建${kinds[category]}档案`}
                </h3>
                <FormCard heading="档案信息">
                  <label>
                    档案名称
                    <input
                      disabled={busy || readOnly}
                      name="story-title"
                      required
                      maxLength={120}
                      value={draft.title}
                      onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                    />
                  </label>
                  {ordered(draft.kind) && (
                    <label>
                      叙事顺序
                      <input
                        disabled={busy || readOnly}
                        name="story-order"
                        type="number"
                        min={0}
                        max={1000000}
                        step={1}
                        required
                        value={draft.order ?? ''}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            order: event.target.value === '' ? null : event.target.valueAsNumber,
                          })
                        }
                      />
                    </label>
                  )}
                  <label>
                    档案笔记
                    <textarea
                      disabled={busy || readOnly}
                      name="story-notes"
                      rows={6}
                      maxLength={8192}
                      value={draft.notes}
                      onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                    />
                  </label>
                </FormCard>
                {links.map(([key, rule]) => {
                  const chosen = draft.references[key] ?? [];
                  const update = (ids: string[]) =>
                    setDraft((value) => {
                      const references = { ...value.references };
                      if (ids.length) references[key] = ids;
                      else delete references[key];
                      return { ...value, references };
                    });
                  return (
                    <StoryLinkPicker
                      key={`${projectId}:${branchId}:${current?.id ?? draft.kind}:${key}`}
                      scope={scope}
                      rule={rule}
                      ids={chosen}
                      disabled={busy}
                      onChange={readOnly ? undefined : update}
                    />
                  );
                })}
                <StoryMedia
                  key={current?.id ?? 'new'}
                  scope={scope}
                  links={draft.references.media ?? []}
                  disabled={busy}
                  onChange={
                    readOnly
                      ? undefined
                      : (ids) =>
                          setDraft((value) => {
                            const references = { ...value.references };
                            if (ids.length) references.media = ids;
                            else delete references.media;
                            return { ...value, references };
                          })
                  }
                />
                {!readOnly && <button disabled={busy || !valid || !changed}>保存档案</button>}
              </form>
              {current?.kind === 'chapter' && (
                <ChapterWriter
                  key={`${current.id}:${current.version}`}
                  target={{ ...scope, id: current.id, version: current.version }}
                  title={current.title}
                  readOnly={readOnly}
                  workflowId={workflowId}
                />
              )}
              {current && current.kind !== 'chapter' && (
                <EntityCanon
                  key={current.id}
                  source={{ ...scope, id: current.id, version: current.version, revision: null }}
                  readOnly={readOnly}
                />
              )}
              {current && (
                <StoryRelations
                  key={`${current.id}:${current.version}`}
                  scope={scope}
                  record={current}
                  leave={leave}
                />
              )}
              {current && current.version > 1 && (
                <section className="story-history" aria-label="档案旧版本">
                  <div className="work-row">
                    <label>
                      历史版本{' '}
                      <input
                        type="number"
                        min={1}
                        max={current.version - 1}
                        step={1}
                        value={revision}
                        onChange={(event) => setRevision(Number(event.target.value))}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={
                        busy ||
                        !Number.isInteger(revision) ||
                        revision < 1 ||
                        revision >= current.version
                      }
                      onClick={() =>
                        void run(async () =>
                          setPrevious(
                            await workspace('story.read', {
                              ...scope,
                              id: current.id,
                              version: revision,
                            }),
                          ),
                        )
                      }
                    >
                      查看旧版本
                    </button>
                  </div>
                  {previous && (
                    <div>
                      <p>
                        版本 {previous.version} · {previous.title}
                      </p>
                      <p className="story-notes">{previous.notes || '无笔记'}</p>
                      {!!previous.references.media?.length && (
                        <StoryMedia
                          key={previous.version}
                          scope={scope}
                          links={previous.references.media}
                        />
                      )}
                    </div>
                  )}
                </section>
              )}
            </div>
          ))}
      </div>
    </section>
  );
}

function StoryLinkPicker({
  scope,
  rule,
  ids,
  disabled,
  onChange,
}: {
  scope: Scope;
  rule: LinkRule;
  ids: string[];
  disabled: boolean;
  onChange?: (ids: string[]) => void;
}) {
  const [page, setPage] = useState<{
    items: Pick<StoryDraftRevision, 'id' | 'title' | 'order'>[];
    next: string | null;
  }>();
  const [search, setSearch] = useState('');
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const { projectId, branchId } = scope;
  const missing = ids.filter((id) => !(id in titles)).join(',');
  useEffect(() => {
    if (!missing) return;
    let active = true;
    void Promise.allSettled(
      missing.split(',').map((id) => workspace('story.head', { projectId, branchId, id })),
    ).then((results) => {
      if (!active) return;
      setUnavailable(results.some((result) => result.status === 'rejected'));
      setTitles((old) => ({
        ...old,
        ...Object.fromEntries(
          results.flatMap((result) =>
            result.status === 'fulfilled' ? [[result.value.id, result.value.title]] : [],
          ),
        ),
      }));
    });
    return () => {
      active = false;
    };
  }, [missing, projectId, branchId]);

  async function load(after: string | null, keyword = search) {
    setBusy(true);
    setError('');
    try {
      const trimmed = keyword.trim();
      if (trimmed) {
        const found = await workspace('story.search', {
          ...scope,
          query: trimmed,
          after,
          kind: rule.kind,
        });
        setPage({
          items: found.items.map((item) => ({ id: item.id, title: item.title, order: null })),
          next: found.next,
        });
      } else {
        setPage(await workspace('story.listKind', { ...scope, kind: rule.kind, after }));
      }
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  const options = page?.items.filter((item) => !ids.includes(item.id));
  return (
    <FormCard
      heading={
        <>
          {rule.name}
          {rule.min > 0 ? `（${ids.length}/${rule.min}）` : ''}
        </>
      }
      aria-busy={busy}
    >
      {!!ids.length && (
        <ul className="story-links">
          {ids.map((id) => {
            const label = titles[id] ?? `档案 ${id.slice(0, 8)}`;
            return (
              <li className="work-row" key={id}>
                <span className="workbench-pill" title={id}>
                  {label}
                </span>
                {onChange && (
                  <button
                    disabled={disabled}
                    type="button"
                    aria-label={`移除关联：${label}`}
                    onClick={() => onChange(ids.filter((value) => value !== id))}
                  >
                    移除
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {missing && unavailable && <p role="status">部分关联档案的名称无法读取。</p>}
      {onChange && ids.length < rule.max && (
        <div className="work-row">
          <input
            type="search"
            aria-label={`按名称检索${rule.name}`}
            placeholder={`按名称检索${rule.name}…`}
            maxLength={120}
            value={search}
            disabled={disabled || busy}
            onChange={(event) => setSearch(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void load(null, event.currentTarget.value);
              }
            }}
          />
          <button type="button" disabled={disabled || busy} onClick={() => void load(null)}>
            {busy
              ? '正在读取档案…'
              : search.trim()
                ? '检索'
                : page
                  ? '刷新候选'
                  : `浏览${rule.name}`}
          </button>
          {options && (
            <select
              aria-label={`添加${rule.name}`}
              disabled={disabled || busy || !options.length}
              value=""
              onChange={(event) => {
                const item = options.find((record) => record.id === event.target.value);
                if (!item) return;
                setTitles((old) => ({ ...old, [item.id]: item.title }));
                onChange([...ids, item.id]);
              }}
            >
              <option disabled={disabled} value="">
                {options.length
                  ? `选择添加${rule.name}（${options.length} 项）`
                  : '没有匹配的可选档案'}
              </option>
              {options.map((item) => (
                <option disabled={disabled} key={item.id} value={item.id}>
                  {item.order === null ? '' : `${item.order} · `}
                  {item.title}
                </option>
              ))}
            </select>
          )}
          {page?.next && (
            <button type="button" disabled={disabled || busy} onClick={() => void load(page.next)}>
              下一页
            </button>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </FormCard>
  );
}

function StoryMedia({
  scope,
  links,
  disabled,
  onChange,
}: {
  scope: Scope;
  links: string[];
  disabled?: boolean;
  onChange?: (ids: string[]) => void;
}) {
  const [assets, setAssets] = useState<Asset[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState('');
  const options = assets?.filter((item) => !links.includes(item.id));
  const { projectId, branchId } = scope;
  const linked = links.length > 0;
  useEffect(() => {
    if (!linked) return;
    let active = true;
    void workspace('asset.list', { projectId, branchId })
      .then((items) => {
        if (active) setAssets(items);
      })
      .catch((cause: unknown) => {
        if (active) setError(explain(cause));
      });
    return () => {
      active = false;
    };
  }, [projectId, branchId, linked]);
  return (
    <FormCard heading={<>关联素材</>}>
      {!links.length && <p>未关联素材。</p>}
      {!!links.length && (
        <ul className="story-links">
          {links.map((id) => (
            <li className="work-row" key={id}>
              <span title={id}>
                {assets?.find((item) => item.id === id)?.name || `素材 ${id.slice(0, 8)}`}
              </span>
              <button
                disabled={disabled}
                type="button"
                aria-expanded={preview === id}
                onClick={() => setPreview(preview === id ? '' : id)}
              >
                {preview === id ? '关闭预览' : '预览'}
              </button>
              {onChange && (
                <button
                  disabled={disabled}
                  type="button"
                  onClick={() => onChange(links.filter((value) => value !== id))}
                >
                  移除关联
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {preview && links.includes(preview) && (
        <LinkedMediaPreview key={preview} scope={scope} id={preview} />
      )}
      {onChange && (
        <div className="work-row">
          <button
            type="button"
            disabled={disabled || loading || links.length >= 16}
            onClick={() => {
              setLoading(true);
              setError('');
              void workspace('asset.list', scope)
                .then(setAssets)
                .catch((cause: unknown) => setError(explain(cause)))
                .finally(() => setLoading(false));
            }}
          >
            {loading ? '正在读取素材…' : assets ? '刷新素材' : '选择分支素材'}
          </button>
          {options && (
            <select
              aria-label="添加关联素材"
              value=""
              disabled={disabled || loading || links.length >= 16 || !options.length}
              onChange={(event) => {
                if (event.currentTarget.value) onChange([...links, event.currentTarget.value]);
              }}
            >
              <option disabled={disabled} value="">
                {links.length >= 16
                  ? '已关联 16 项素材'
                  : options.length
                    ? '添加关联素材'
                    : '没有其他可关联素材'}
              </option>
              {options.map((item) => (
                <option disabled={disabled} key={item.id} value={item.id}>
                  {item.name
                    ? `${item.name} · ${item.id.slice(0, 8)}`
                    : `素材 ${item.id.slice(0, 8)}`}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </FormCard>
  );
}
