import { useEffect, useRef, useState } from 'react';
import type {
  StoryConnections,
  StoryDraftRevision,
  StoryKind,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';
import { storyKindLabels, storyRoute } from './workspace-navigation';

const relation: Record<string, string> = {
  characters: '关联人物',
  arc: '所属故事线',
  participants: '参与人物',
  location: '地点',
  chapter: '关联章节',
  viewpoint: '视角人物',
  facts: '引用事实',
  events: '关联事件',
  known_by: '已知人物',
  planted: '埋设章节',
  payoff: '回收章节',
};
type Scope = { projectId: string; branchId: string };

function ObjectGroup({
  projectId,
  branchId,
  kind,
  visible,
  query,
  follow,
}: Scope & {
  kind: StoryKind;
  visible: boolean;
  query: string;
  follow: (entry: StoryDraftRevision, origin: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [objects, setObjects] = useState<StoryDraftRevision[]>();
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [pageCursors, setPageCursors] = useState<(string | null)[]>([null]);
  const after = pageCursors.at(-1) ?? null;
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open || !visible) return;
    let current = true;
    setBusy(true);
    setError('');
    void workspace('story.listKind', { projectId, branchId, kind, after })
      .then((result) => {
        if (!current) return;
        setObjects(result.items);
        setNext(result.next);
      })
      .catch((cause: unknown) => {
        if (!current) return;
        setObjects(undefined);
        setNext(null);
        setError(explain(cause));
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [projectId, branchId, kind, visible, open, after, attempt]);

  const filtered = objects?.filter(({ title }) => title.toLocaleLowerCase().includes(query));

  return (
    <div className="spatial-object-group">
      <button
        ref={toggle}
        type="button"
        aria-expanded={open}
        aria-controls={`spatial-kind-${kind}`}
        onClick={() => setOpen(!open)}
      >
        {storyKindLabels[kind]}
      </button>
      {open && !busy && objects && (
        <span>{after || next ? `本页 ${objects.length} 项` : `${objects.length} 项`}</span>
      )}
      <div
        id={`spatial-kind-${kind}`}
        hidden={!open}
        aria-busy={busy}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          toggle.current?.focus();
          setOpen(false);
        }}
      >
        {busy && <p role="status">正在读取{storyKindLabels[kind]}…</p>}
        {error && <p role="alert">{error}</p>}
        {!busy && filtered?.length === 0 && (
          <p>{query ? '已读取的档案中没有匹配项。' : '暂无档案。'}</p>
        )}
        <ul className="work-list">
          {filtered?.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                data-story-origin={entry.id}
                onClick={() => follow(entry, entry.id)}
              >
                {entry.title}
              </button>
              <span>草稿版本 {entry.version}</span>
            </li>
          ))}
        </ul>
        {pageCursors.length > 1 && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setPageCursors((value) => value.slice(0, -1))}
          >
            上一页
          </button>
        )}
        {next && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setPageCursors((value) => [...value, next])}
          >
            下一页
          </button>
        )}
        {error && (
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            重新读取
          </button>
        )}
      </div>
    </div>
  );
}

export function SpatialObjects({ projectId, branchId, visible }: Scope & { visible: boolean }) {
  const [query, setQuery] = useState('');
  const [trail, setTrail] = useState<StoryDraftRevision[]>([]);
  const selected = trail.at(-1);
  const section = useRef<HTMLElement>(null);
  const restore = useRef<HTMLButtonElement | null>(null);
  const filter = useRef<HTMLInputElement>(null);
  const restoreKey = useRef<string | undefined>(undefined);
  const [originKeys, setOriginKeys] = useState<string[]>([]);

  useEffect(() => {
    if (restoreKey.current) {
      const key = restoreKey.current;
      const button = Array.from(
        section.current?.querySelectorAll<HTMLButtonElement>('button[data-story-origin]') ?? [],
      ).find((item) => item.dataset.storyOrigin === key && !item.closest('[hidden]'));
      (button ?? restore.current ?? filter.current)?.focus();
      restoreKey.current = undefined;
    } else if (selected) restore.current?.focus();
  }, [selected]);

  function follow(entry: StoryDraftRevision, origin: string) {
    setOriginKeys((current) => [...current, origin]);
    setTrail((current) => [...current, entry]);
  }

  return (
    <section ref={section} className="spatial-objects" aria-label="当前分支故事档案">
      <h3>当前分支故事档案</h3>
      {selected && (
        <>
          <button
            ref={restore}
            type="button"
            onClick={() => {
              restoreKey.current = originKeys.at(-1);
              setOriginKeys((current) => current.slice(0, -1));
              setTrail((current) => current.slice(0, -1));
            }}
          >
            返回上一级
          </button>
          <h4>{selected.title}</h4>
          <p>
            {storyKindLabels[selected.kind]} · 草稿版本 {selected.version}
          </p>
          <time dateTime={selected.updated_at}>
            {new Date(selected.updated_at).toLocaleString()}
          </time>
          {selected.notes && <p className="spatial-notes">{selected.notes}</p>}
          <p>
            <a
              href={`#/${storyRoute[selected.kind]}?id=${selected.id}&version=${selected.version}`}
            >
              打开档案
            </a>
          </p>
        </>
      )}
      <div hidden={!!selected} className="spatial-object-groups">
        <label>
          筛选已载入档案{' '}
          <input
            ref={filter}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {(Object.keys(storyKindLabels) as StoryKind[]).map((kind) => (
          <ObjectGroup
            key={kind}
            kind={kind}
            projectId={projectId}
            branchId={branchId}
            visible={visible}
            query={query.trim().toLocaleLowerCase()}
            follow={follow}
          />
        ))}
      </div>
      {trail.map((entry, index) => (
        <div key={`${index}:${entry.id}:${entry.version}`} hidden={index !== trail.length - 1}>
          <SpatialConnections
            projectId={projectId}
            branchId={branchId}
            selected={entry}
            visible={visible}
            follow={follow}
          />
        </div>
      ))}
    </section>
  );
}

function SpatialConnections({
  projectId,
  branchId,
  selected,
  visible,
  follow,
}: Scope & {
  selected: StoryDraftRevision;
  visible: boolean;
  follow: (entry: StoryDraftRevision, origin: string) => void;
}) {
  const [connections, setConnections] = useState<StoryConnections>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [direction, setDirection] = useState<'all' | 'outgoing' | 'incoming'>('all');
  const [role, setRole] = useState('');
  const [refresh, setRefresh] = useState(0);
  const request = useRef(0);
  const { id, version } = selected;

  useEffect(() => {
    if (!visible) return;
    const sequence = ++request.current;
    setBusy(true);
    setError('');
    void workspace('story.connections', { projectId, branchId, id, after: null })
      .then((page) => {
        if (request.current === sequence) setConnections(page);
      })
      .catch((cause: unknown) => {
        if (request.current !== sequence) return;
        setConnections(undefined);
        setError(explain(cause));
      })
      .finally(() => {
        if (request.current === sequence) setBusy(false);
      });
    return () => {
      request.current += 1;
    };
  }, [projectId, branchId, id, refresh, visible]);

  async function run(operation: (stillCurrent: () => boolean) => Promise<void>) {
    if (busy) return;
    const sequence = ++request.current;
    const stillCurrent = () => request.current === sequence;
    setBusy(true);
    setError('');
    try {
      await operation(stillCurrent);
    } catch (cause) {
      if (stillCurrent()) setError(explain(cause));
    } finally {
      if (stillCurrent()) setBusy(false);
    }
  }

  const current = connections?.version === version ? connections : undefined;
  const edges = (['outgoing', 'incoming'] as const).flatMap((side) =>
    direction === 'all' || direction === side
      ? (current?.[side] ?? [])
          .filter((edge) => !role || edge.role === role)
          .map((edge) => ({ edge, side, key: `${side}:${edge.role}:${edge.id}` }))
      : [],
  );
  return (
    <section aria-label="档案引用" aria-busy={busy}>
      <h4>档案引用</h4>
      {busy && <p role="status">正在读取关系…</p>}
      {error && <p role="alert">{error}</p>}
      {connections && !current && (
        <p role="status">档案已更新。返回档案列表，重新打开最新版本后可追踪关系。</p>
      )}
      {!connections && !busy && (
        <button
          type="button"
          onClick={() => {
            setError('');
            setBusy(true);
            setRefresh((value) => value + 1);
          }}
        >
          重新读取关系
        </button>
      )}
      {current && (
        <>
          <div className="work-row">
            <label>
              方向{' '}
              <select
                value={direction}
                onChange={(event) => setDirection(event.currentTarget.value as typeof direction)}
              >
                <option value="all">全部</option>
                <option value="outgoing">指向</option>
                <option value="incoming">来自</option>
              </select>
            </label>
            <label>
              关系{' '}
              <select value={role} onChange={(event) => setRole(event.currentTarget.value)}>
                <option value="">全部</option>
                {Object.entries(relation).map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!edges.length && (
            <p>{current.next ? '当前已读取的关系没有匹配项。' : '没有匹配的关系。'}</p>
          )}
          <ul className="work-list">
            {edges.map(({ edge, side, key }) => (
              <li key={key}>
                <button
                  type="button"
                  data-story-origin={key}
                  aria-disabled={busy}
                  onClick={() =>
                    void run(async (stillCurrent) => {
                      const entry = await workspace('story.read', {
                        projectId,
                        branchId,
                        id: edge.id,
                        version: edge.version,
                      });
                      if (stillCurrent()) follow(entry, key);
                    })
                  }
                >
                  {edge.title}
                </button>
                <span>
                  {side === 'outgoing' ? '指向' : '来自'} · {relation[edge.role] ?? edge.role} ·
                  草稿版本 {edge.version}
                </span>
              </li>
            ))}
          </ul>
          {current.next && direction !== 'outgoing' && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async (stillCurrent) => {
                  const page = await workspace('story.connections', {
                    projectId,
                    branchId,
                    id,
                    after: current.next,
                  });
                  if (stillCurrent())
                    setConnections(
                      page.version === version
                        ? {
                            ...page,
                            outgoing: current.outgoing,
                            incoming: [...current.incoming, ...page.incoming],
                          }
                        : page,
                    );
                })
              }
            >
              加载更多传入关系
            </button>
          )}
        </>
      )}
    </section>
  );
}
