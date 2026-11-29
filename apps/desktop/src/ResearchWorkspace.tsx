import { FormCard, ConfirmButton, useConfirmAction } from './ui/ConfirmPopover';
import { useEffect, useRef, useState } from 'react';
import type {
  DesktopOperations,
  KnowledgePackSummary,
  ResearchNote,
  ResearchReviewCategory,
  ResearchReviewQueue,
  ResearchRevision,
  ResearchStatus,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

type Scope = { projectId: string; branchId: string };
type SearchFilters = Pick<
  DesktopOperations['research.topicSearch'][0],
  'knowledgePack' | 'verifiedOnly'
>;
const empty: ResearchNote = {
  title: '',
  creator: '',
  source: '',
  url: '',
  published: '',
  accessed: '',
  excerpt: '',
};
const fields = [
  ['title', '标题', 200, true],
  ['source', '来源', 300, true],
  ['creator', '作者', 200, false],
  ['url', '来源网址', 2048, false],
  ['published', '发布日期', 10, false],
  ['accessed', '查阅日期', 10, false],
] as const;
const statusLabel: Record<ResearchStatus, string> = {
  Provisional: '待验证',
  Verified: '已查证',
  Contested: '有争议',
  Deprecated: '已废弃',
};
const reviewLabels: Record<ResearchReviewCategory, string> = {
  provisional: '待验证',
  contested: '有争议',
  stale: '至少 365 天未复查',
  incomplete: '出处信息待补',
  same_source: '同源资料',
  citation_conflict: '出处信息有出入',
  deprecated: '已废弃',
  revision_changed: '引用版本已变动',
};

function ReviewQueue({
  scope,
  packs,
  revision,
  disabled,
  onOpen,
}: {
  scope: Scope;
  packs: KnowledgePackSummary[];
  revision: number;
  disabled: boolean;
  onOpen: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<ResearchReviewCategory>('provisional');
  const [packId, setPackId] = useState('');
  const [queue, setQueue] = useState<ResearchReviewQueue>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);
  const { projectId, branchId } = scope;
  const packVersion = packs.find((pack) => pack.id === packId)?.version;
  const activeCategory =
    category === 'revision_changed' && packVersion === undefined ? 'provisional' : category;

  useEffect(() => {
    if (!open) return;
    const id = ++request.current;
    setQueue(undefined);
    setError('');
    setBusy(true);
    void workspace('research.reviewQueue', {
      projectId,
      branchId,
      category: activeCategory,
      after: null,
      ...(packVersion !== undefined ? { knowledgePack: { id: packId, version: packVersion } } : {}),
    })
      .then((result) => {
        if (request.current === id) setQueue(result);
      })
      .catch((cause: unknown) => {
        if (request.current === id) setError(explain(cause));
      })
      .finally(() => {
        if (request.current === id) setBusy(false);
      });
    return () => {
      ++request.current;
    };
  }, [open, activeCategory, revision, refresh, projectId, branchId, packId, packVersion]);

  async function more(after: string) {
    const id = ++request.current;
    setError('');
    setBusy(true);
    try {
      const result = await workspace('research.reviewQueue', {
        projectId,
        branchId,
        category: activeCategory,
        after,
        ...(packVersion !== undefined
          ? { knowledgePack: { id: packId, version: packVersion } }
          : {}),
      });
      if (request.current === id)
        setQueue((previous) => ({
          ...result,
          items: [...(previous?.items ?? []), ...result.items],
        }));
    } catch (cause) {
      if (request.current === id) setError(explain(cause));
    } finally {
      if (request.current === id) setBusy(false);
    }
  }

  return (
    <details
      className="story-history"
      aria-busy={busy}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>资料复核队列</summary>
      <div className="work-row">
        <label>
          知识包{' '}
          <select
            value={packVersion === undefined ? '' : packId}
            onChange={(event) => {
              setQueue(undefined);
              setError('');
              setPackId(event.currentTarget.value);
              if (!event.currentTarget.value && category === 'revision_changed')
                setCategory('provisional');
            }}
          >
            <option value="">整个分支</option>
            {packs.map((pack) => (
              <option key={pack.id} value={pack.id}>
                {pack.name} · 版本 {pack.version}
              </option>
            ))}
          </select>
        </label>
        <label>
          复核类别{' '}
          <select
            value={activeCategory}
            onChange={(event) => {
              setQueue(undefined);
              setError('');
              setCategory(event.currentTarget.value as ResearchReviewCategory);
            }}
          >
            {Object.entries(reviewLabels)
              .filter(([key]) => key !== 'revision_changed' || packVersion !== undefined)
              .map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
          </select>
        </label>
        <button type="button" disabled={busy} onClick={() => setRefresh((value) => value + 1)}>
          刷新队列
        </button>
      </div>
      {queue?.cutoff && <p>查阅日期：{queue.cutoff} 或更早</p>}
      {busy && <p role="status">正在读取复核队列…</p>}
      {error && <p role="alert">{error}</p>}
      {queue && !queue.items.length && <p>此类别暂无资料。</p>}
      {!!queue?.items.length && (
        <ul className="story-records">
          {queue.items.map((item) => (
            <li key={item.id}>
              <button type="button" disabled={disabled} onClick={() => onOpen(item.id)}>
                <span>{item.title}</span>
                <small>
                  {statusLabel[item.status]} · 版本 {item.version}
                  {item.pinnedVersion !== undefined &&
                    item.pinnedVersion !== item.version &&
                    ` · 知识包引用版本 ${item.pinnedVersion}`}
                  {' · '}
                  {item.source}
                </small>
              </button>
            </li>
          ))}
        </ul>
      )}
      {queue?.next && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (queue.next) void more(queue.next);
          }}
        >
          加载更多
        </button>
      )}
    </details>
  );
}

function ResearchOrigins({ scope, item }: { scope: Scope; item: ResearchRevision }) {
  const [source, setSource] = useState<ResearchRevision>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [derived, setDerived] = useState<DesktopOperations['research.derivatives'][1]>();
  async function open(id: string, version: number) {
    setBusy(true);
    setError('');
    setSource(undefined);
    try {
      setSource(await workspace('research.read', { ...scope, id, version }));
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  async function load() {
    setBusy(true);
    setError('');
    try {
      const page = await workspace('research.derivatives', {
        ...scope,
        id: item.id,
        version: item.version,
        after: derived?.next ?? null,
      });
      setDerived({ ...page, items: [...(derived?.items ?? []), ...page.items] });
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details aria-busy={busy}>
      <summary>资料出处与派生</summary>
      {!!item.origins?.length && (
        <ol>
          {item.origins.map((origin, index) => (
            <li key={`${origin.id}:${origin.version}`}>
              <button
                type="button"
                disabled={busy}
                onClick={() => void open(origin.id, origin.version)}
              >
                查看来源 {index + 1} · 版本 {origin.version}
              </button>
            </li>
          ))}
        </ol>
      )}
      {!!derived?.items.length && (
        <ul>
          {derived.items.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => void open(entry.id, entry.version)}
              >
                {entry.title} · 版本 {entry.version} · {statusLabel[entry.status]}
              </button>
            </li>
          ))}
        </ul>
      )}
      {derived?.items.length === 0 && <p>此版本没有派生资料。</p>}
      {(!derived || derived.next) && (
        <button type="button" disabled={busy} onClick={() => void load()}>
          {derived ? '加载更多派生资料' : '查找派生资料'}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {source && (
        <label>
          {source.title} · 版本 {source.version}
          <textarea readOnly rows={5} value={source.excerpt} />
        </label>
      )}
    </details>
  );
}

function fieldsOf(item?: ResearchRevision): ResearchNote {
  if (!item) return empty;
  const { title, creator, source, url, published, accessed, excerpt } = item;
  return { title, creator, source, url, published, accessed, excerpt };
}

function SplitResearch({
  item,
  disabled,
  onSplit,
}: {
  item: ResearchRevision;
  disabled: boolean;
  onSplit: (boundary: number, titles: [string, string], commandId: string) => void;
}) {
  const characters = Array.from(item.excerpt);
  const [boundary, setBoundary] = useState(() => Math.floor(characters.length / 2));
  const [left, setLeft] = useState(() => `${Array.from(item.title).slice(0, 190).join('')}（一）`);
  const [right, setRight] = useState(
    () => `${Array.from(item.title).slice(0, 190).join('')}（二）`,
  );
  const retry = useRef<{ fingerprint: string; id: string } | null>(null);
  const first = characters.slice(0, boundary).join('').trim();
  const second = characters.slice(boundary).join('').trim();
  const valid =
    Number.isInteger(boundary) &&
    boundary > 0 &&
    boundary < characters.length &&
    !!first &&
    !!second &&
    !!left.trim() &&
    !!right.trim() &&
    left.trim() !== right.trim();

  return (
    <details className="story-history">
      <summary>拆分摘录</summary>
      <form onSubmit={(event) => event.preventDefault()}>
        <FormCard heading="资料拆分">
          <label>
            分隔位置
            <input
              disabled={disabled}
              type="number"
              min={1}
              max={characters.length - 1}
              step={1}
              required
              value={Number.isNaN(boundary) ? '' : boundary}
              onChange={(event) => setBoundary(event.currentTarget.valueAsNumber)}
            />
          </label>
          <label>
            第一条标题
            <input
              disabled={disabled}
              required
              maxLength={200}
              value={left}
              onChange={(event) => setLeft(event.currentTarget.value)}
            />
          </label>
          <label>
            第一条摘录
            <textarea disabled={disabled} readOnly rows={4} value={first} />
          </label>
          <label>
            第二条标题
            <input
              disabled={disabled}
              required
              maxLength={200}
              value={right}
              onChange={(event) => setRight(event.currentTarget.value)}
            />
          </label>
          <label>
            第二条摘录
            <textarea disabled={disabled} readOnly rows={4} value={second} />
          </label>
          <ConfirmButton
            disabled={disabled || !valid}
            label={'拆分并废弃原资料'}
            message={'创建两条待验证资料，并将原资料的新版本标记为已废弃？'}
            onConfirm={() => {
              if (!valid || disabled) return;
              const titles: [string, string] = [left.trim(), right.trim()];
              const fingerprint = JSON.stringify([boundary, titles]);
              if (retry.current?.fingerprint !== fingerprint)
                retry.current = { fingerprint, id: crypto.randomUUID() };
              onSplit(boundary, titles, retry.current.id);
            }}
          />
        </FormCard>
      </form>
    </details>
  );
}

export function ResearchWorkspace({
  scope,
  readOnly,
  target,
}: {
  scope: Scope;
  readOnly: boolean;
  target?: { id: string; version: number };
}) {
  const { confirmAction, renderConfirmation } = useConfirmAction();
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [packs, setPacks] = useState<KnowledgePackSummary[]>([]);
  const [packKey, setPackKey] = useState('');
  const [packError, setPackError] = useState('');
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [appliedFilters, setAppliedFilters] = useState<SearchFilters>({});
  const [coverage, setCoverage] =
    useState<DesktopOperations['research.topicSearch'][1]['coverage']>(null);
  const [records, setRecords] = useState<ResearchRevision[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [current, setCurrent] = useState<ResearchRevision>();
  const [draft, setDraft] = useState<ResearchNote>(empty);
  const [version, setVersion] = useState(1);
  const [prior, setPrior] = useState<ResearchRevision>();
  const [localDocument, setLocalDocument] = useState<{
    title: string;
    source: string;
    content: string;
    commandId: string;
  }>();
  const [importedCount, setImportedCount] = useState<number>();
  const [reviewRevision, setReviewRevision] = useState(0);
  const [splitParts, setSplitParts] = useState<ResearchRevision[]>([]);
  const retry = useRef<{ key: string; id: string } | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(fieldsOf(current));
  const refreshOnly =
    current?.status === 'Verified' &&
    draft.accessed > current.accessed &&
    JSON.stringify({ ...draft, accessed: current.accessed }) === JSON.stringify(fieldsOf(current));
  const { projectId, branchId } = scope;

  useEffect(() => {
    let active = true;
    void workspace('research.search', { projectId, branchId, query: '', after: null })
      .then((items) => {
        if (!active) return;
        setRecords(items);
        setCursor(items.length === 20 ? items.at(-1)!.id : null);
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

  useEffect(() => {
    let active = true;
    async function load() {
      const items: KnowledgePackSummary[] = [];
      let after: string | null = null;
      do {
        const page: KnowledgePackSummary[] = await workspace('knowledge.list', {
          projectId,
          branchId,
          after,
        });
        if (!active) return;
        items.push(...page);
        after = page.length === 20 ? page.at(-1)!.id : null;
      } while (after);
      setPacks(items);
    }
    void load().catch((cause: unknown) => {
      if (active) setPackError(explain(cause));
    });
    return () => {
      active = false;
    };
  }, [projectId, branchId]);

  async function find(
    keyword: string,
    after: string | null,
    filters: SearchFilters = appliedFilters,
  ) {
    const { items, coverage: found } = await workspace('research.topicSearch', {
      ...scope,
      query: keyword.trim(),
      after,
      ...filters,
    });
    setRecords((previous) => (after ? [...previous, ...items] : items));
    if (!after) {
      setCoverage(found);
      setAppliedFilters(filters);
    }
    setAppliedQuery(keyword.trim());
    setCursor(items.length === 20 ? items.at(-1)!.id : null);
  }

  function select(item?: ResearchRevision) {
    confirmAction(
      Boolean(dirty),
      '放弃未保存的研究资料修改？',
      () => {
        setCurrent(item);
        setDraft(fieldsOf(item));
        setVersion(Math.max(1, (item?.version ?? 1) - 1));
        setPrior(undefined);
        setSplitParts([]);
        setError('');
        retry.current = null;
      },
      '确认放弃',
    );
  }

  function openReview(id: string) {
    confirmAction(
      Boolean(dirty),
      '放弃未保存的研究资料修改？',
      () => {
        void run(async () => {
          const item = await workspace('research.head', { ...scope, id });
          setCurrent(item);
          setDraft(fieldsOf(item));
          setVersion(Math.max(1, item.version - 1));
          setPrior(undefined);
          setSplitParts([]);
          retry.current = null;
          requestAnimationFrame(() => document.getElementById('research-current-record')?.focus());
        });
      },
      '确认放弃',
    );
  }

  const targetKey = target ? `${target.id}:${target.version}` : '';
  const handledTarget = useRef('');
  useEffect(() => {
    if (!targetKey) {
      handledTarget.current = '';
      return;
    }
    if (!target || busy || handledTarget.current === targetKey) return;
    handledTarget.current = targetKey;

    confirmAction(
      Boolean(dirty),
      '放弃未保存的研究资料修改？',
      () => {
        void run(async () => {
          const item = await workspace('research.head', { ...scope, id: target.id });
          const historical =
            target.version !== item.version
              ? await workspace('research.read', {
                  ...scope,
                  id: target.id,
                  version: target.version,
                })
              : undefined;
          setCurrent(item);
          setDraft(fieldsOf(item));
          setVersion(historical ? historical.version : Math.max(1, item.version - 1));
          setPrior(historical);
          setSplitParts([]);
          retry.current = null;
          requestAnimationFrame(() => document.getElementById('research-current-record')?.focus());
        });
      },
      '确认放弃',
    );
  }, [targetKey, busy]);

  return (
    <section
      aria-label="研究资料"
      aria-busy={busy}
      data-unsaved-work={dirty || !!localDocument || undefined}
    >
      {renderConfirmation(busy)}
      <h2>研究资料</h2>
      <div className="work-row">
        <span className="workbench-pill">
          已启用知识包：{packs.filter((item) => item.enabled).length} / {packs.length}
        </span>
        <a href="#/extensions">管理知识包</a>
        <a href="#/writing">前往写作工作台挂载知识包 →</a>
      </div>
      {error && <p role="alert">{error}</p>}
      <ReviewQueue
        scope={scope}
        packs={packs}
        revision={reviewRevision}
        disabled={busy}
        onOpen={openReview}
      />
      <form
        className="work-row"
        onSubmit={(event) => {
          event.preventDefault();
          const pack = packs.find((item) => `${item.id}:${item.version}` === packKey);
          void run(() =>
            find(query, null, {
              ...(pack ? { knowledgePack: { id: pack.id, version: pack.version } } : {}),
              verifiedOnly,
            }),
          );
        }}
      >
        <label>
          关键词{' '}
          <input
            type="search"
            value={query}
            maxLength={160}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
        <label>
          知识包{' '}
          <select
            value={packKey}
            disabled={busy}
            onChange={(event) => setPackKey(event.currentTarget.value)}
          >
            <option value="">整个分支</option>
            {packs.map((pack) => (
              <option key={pack.id} value={`${pack.id}:${pack.version}`}>
                {pack.name} · 版本 {pack.version}
                {pack.enabled ? '' : '（已停用）'}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={verifiedOnly}
            disabled={busy}
            onChange={(event) => setVerifiedOnly(event.currentTarget.checked)}
          />{' '}
          仅已查证
        </label>
        <button disabled={busy}>搜索</button>
      </form>
      {packError && <p role="alert">知识包：{packError}</p>}
      {coverage && (
        <p role="status">
          {appliedQuery ? `「${appliedQuery}」：` : ''}
          {coverage.matches === 0
            ? '没有匹配资料'
            : coverage.verified === 0
              ? `匹配 ${coverage.matches} 条，没有已查证资料`
              : `匹配 ${coverage.matches} 条，其中 ${coverage.verified} 条已查证`}
          。
        </p>
      )}
      {!readOnly && (
        <details className="story-history">
          <summary>导入本地 TXT / Markdown</summary>
          <label>
            UTF-8 文件{' '}
            <input
              type="file"
              accept=".txt,.md,.markdown,text/plain,text/markdown"
              disabled={busy}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (!file) return;
                confirmAction(
                  Boolean(localDocument),
                  '替换尚未导入的文件？',
                  () => {
                    setImportedCount(undefined);
                    void run(async () => {
                      if (!/\.(?:txt|md|markdown)$/i.test(file.name) || file.size > 524288) {
                        setError('请选择不超过 512 KiB 的 UTF-8 文本或 Markdown 文件。');
                        return;
                      }
                      let content: string;
                      try {
                        content = new TextDecoder('utf-8', { fatal: true }).decode(
                          await file.arrayBuffer(),
                        );
                      } catch {
                        setError('无法读取文件，请确认使用 UTF-8 编码。');
                        return;
                      }
                      if (
                        !content.trim() ||
                        content.includes('\0') ||
                        Array.from(content).length > 131072
                      ) {
                        setError('资料须为有效文本，且不超过 131,072 个字符。');
                        return;
                      }
                      const name = file.name.replace(/[\x00-\x1f]/g, ' ').trim();
                      setLocalDocument({
                        title: Array.from(name.replace(/\.[^.]+$/, '') || name)
                          .slice(0, 180)
                          .join(''),
                        source: name,
                        content,
                        commandId: crypto.randomUUID(),
                      });
                    });
                  },
                  '确认替换',
                );
              }}
            />
          </label>
          {localDocument && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  const ids = await workspace('research.importText', {
                    ...scope,
                    ...localDocument,
                  });
                  setLocalDocument(undefined);
                  setImportedCount(ids.length);
                  setReviewRevision((value) => value + 1);
                  setQuery('');
                  setPackKey('');
                  setVerifiedOnly(false);
                  await find('', null, {});
                });
              }}
            >
              <label>
                资料标题{' '}
                <input
                  required
                  maxLength={180}
                  value={localDocument.title}
                  disabled={busy}
                  onChange={(event) =>
                    setLocalDocument({
                      ...localDocument,
                      title: event.currentTarget.value,
                      commandId: crypto.randomUUID(),
                    })
                  }
                />
              </label>
              <label>
                来源{' '}
                <input
                  required
                  maxLength={300}
                  value={localDocument.source}
                  disabled={busy}
                  onChange={(event) =>
                    setLocalDocument({
                      ...localDocument,
                      source: event.currentTarget.value,
                      commandId: crypto.randomUUID(),
                    })
                  }
                />
              </label>
              <label>
                内容预览 <textarea readOnly rows={5} value={localDocument.content.slice(0, 800)} />
              </label>
              <button
                disabled={busy || !localDocument.title.trim() || !localDocument.source.trim()}
              >
                导入为待验证资料
              </button>
              <button type="button" disabled={busy} onClick={() => setLocalDocument(undefined)}>
                取消
              </button>
            </form>
          )}
          {importedCount !== undefined && (
            <p role="status">已导入 {importedCount} 条待验证资料。</p>
          )}
        </details>
      )}
      <div className="story-columns">
        <div>
          <div className="work-row">
            <h3>资料列表</h3>
            {!readOnly && (
              <button type="button" disabled={busy} onClick={() => select()}>
                新建资料
              </button>
            )}
          </div>
          {busy && <p role="status">正在读取或保存资料…</p>}
          {!busy && !records.length && !coverage && (
            <p>{appliedQuery ? '没有匹配的资料。' : '当前分支暂无研究资料。'}</p>
          )}
          <ul className="story-records">
            {records.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={item.id === current?.id}
                  onClick={() => select(item)}
                >
                  <span>{item.title}</span>
                  <small>
                    {item.source} · 版本 {item.version} ·{' '}
                    <span className={`research-status status-${item.status}`}>
                      {statusLabel[item.status]}
                    </span>
                  </small>
                </button>
              </li>
            ))}
          </ul>
          {cursor && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => find(appliedQuery, cursor))}
            >
              加载更多
            </button>
          )}
        </div>
        <div>
          {(current || !readOnly) && (
            <form
              className="story-history work-editor"
              onSubmit={(event) => {
                event.preventDefault();
                if (readOnly || !dirty) return;
                void run(async () => {
                  const request = {
                    ...scope,
                    id: current?.id ?? null,
                    expected: current?.version ?? 0,
                    note: draft,
                  };
                  const key = JSON.stringify({ request, refreshOnly });
                  if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
                  const item = refreshOnly
                    ? await workspace('research.refreshAccess', {
                        ...scope,
                        id: current.id,
                        expected: current.version,
                        accessed: draft.accessed,
                        commandId: retry.current.id,
                      })
                    : await workspace('research.save', {
                        ...request,
                        commandId: retry.current.id,
                      });
                  retry.current = null;
                  setCurrent(item);
                  setDraft(fieldsOf(item));
                  setVersion(Math.max(1, item.version - 1));
                  setPrior(undefined);
                  setReviewRevision((value) => value + 1);
                  await find(appliedQuery, null);
                });
              }}
            >
              <h3 id="research-current-record" tabIndex={-1}>
                {current
                  ? `资料版本 ${current.version} · ${statusLabel[current.status]}`
                  : '新建待验证资料'}
              </h3>
              {fields.map(([field, label, maxLength, required]) => (
                <label key={field}>
                  {label}
                  <input
                    type={
                      field === 'published' || field === 'accessed'
                        ? 'date'
                        : field === 'url'
                          ? 'url'
                          : 'text'
                    }
                    name={`research-${field}`}
                    value={draft[field]}
                    maxLength={maxLength}
                    required={required}
                    readOnly={busy || readOnly}
                    onChange={(event) => setDraft({ ...draft, [field]: event.currentTarget.value })}
                  />
                </label>
              ))}
              <label>
                证据摘录
                <textarea
                  name="research-excerpt"
                  rows={7}
                  maxLength={4096}
                  required
                  value={draft.excerpt}
                  readOnly={busy || readOnly}
                  onChange={(event) => setDraft({ ...draft, excerpt: event.currentTarget.value })}
                />
              </label>
              {!readOnly && (
                <button disabled={busy || !dirty}>
                  {refreshOnly ? '记录重新查阅并保留查证' : '保存资料版本'}
                </button>
              )}
            </form>
          )}
          {current && (
            <AssessmentEditor
              key={`${current.id}:${current.version}`}
              item={current}
              disabled={busy || dirty || readOnly}
              readOnly={readOnly}
              onAssess={(assessment) =>
                void run(async () => {
                  const item = await workspace('research.assess', {
                    ...scope,
                    id: current.id,
                    expected: current.version,
                    commandId: crypto.randomUUID(),
                    assessment,
                  });
                  setCurrent(item);
                  setVersion(current.version);
                  setPrior(undefined);
                  setReviewRevision((value) => value + 1);
                  await find(appliedQuery, null);
                })
              }
            />
          )}
          {current && (
            <KnowledgeReview
              key={`${current.id}:${current.version}`}
              scope={scope}
              item={current}
              disabled={busy || dirty}
              readOnly={readOnly}
              onMerge={(input) =>
                run(async () => {
                  const { merged } = await workspace('research.merge', input);
                  setCurrent(merged);
                  setDraft(fieldsOf(merged));
                  setVersion(1);
                  setPrior(undefined);
                  setSplitParts([]);
                  setReviewRevision((value) => value + 1);
                  await find(appliedQuery, null);
                  requestAnimationFrame(() =>
                    document.getElementById('research-current-record')?.focus(),
                  );
                })
              }
              onRetire={(input) =>
                run(async () => {
                  const item = await workspace('research.retireDuplicate', input);
                  setCurrent(item);
                  setDraft(fieldsOf(item));
                  setVersion(item.version - 1);
                  setPrior(undefined);
                  setReviewRevision((value) => value + 1);
                  await find(appliedQuery, null);
                })
              }
            />
          )}
          {current &&
            current.status !== 'Deprecated' &&
            Array.from(current.excerpt).length > 1 &&
            !readOnly && (
              <SplitResearch
                key={`${current.id}:${current.version}`}
                item={current}
                disabled={busy || dirty}
                onSplit={(boundary, titles, commandId) =>
                  void run(async () => {
                    const result = await workspace('research.split', {
                      ...scope,
                      id: current.id,
                      expected: current.version,
                      boundary,
                      titles,
                      commandId,
                    });
                    setCurrent(result.original);
                    setDraft(fieldsOf(result.original));
                    setVersion(current.version);
                    setPrior(undefined);
                    setSplitParts(result.parts);
                    setReviewRevision((value) => value + 1);
                    await find(appliedQuery, null);
                  })
                }
              />
            )}
          {!!splitParts.length && (
            <div className="work-row" role="status">
              <span>已生成待验证资料：</span>
              {splitParts.map((part) => (
                <button
                  key={part.id}
                  type="button"
                  disabled={busy}
                  onClick={() => openReview(part.id)}
                >
                  {part.title}
                </button>
              ))}
            </div>
          )}
          {current && (
            <ResearchOrigins
              key={`${current.id}:${current.version}`}
              scope={scope}
              item={current}
            />
          )}
          {current && current.version > 1 && (
            <div className="story-history">
              <div className="work-row">
                <label>
                  历史版本{' '}
                  <input
                    type="number"
                    min={1}
                    max={current.version - 1}
                    value={Number.isNaN(version) ? '' : version}
                    onChange={(event) => setVersion(event.currentTarget.valueAsNumber)}
                  />
                </label>
                <button
                  type="button"
                  disabled={
                    busy || !Number.isInteger(version) || version < 1 || version >= current.version
                  }
                  onClick={() =>
                    void run(async () =>
                      setPrior(
                        await workspace('research.read', { ...scope, id: current.id, version }),
                      ),
                    )
                  }
                >
                  查看旧版本
                </button>
              </div>
              {prior && (
                <details open>
                  <summary>
                    版本 {prior.version} · {prior.title} · {statusLabel[prior.status]}
                  </summary>
                  {prior.rationale && <p>{prior.rationale}</p>}
                  <ResearchOrigins
                    key={`${prior.id}:${prior.version}`}
                    scope={scope}
                    item={prior}
                  />
                  {prior.confidence !== null && <p>可信度：{prior.confidence}%</p>}
                  <dl>
                    {fields
                      .filter(([field]) => !!prior[field])
                      .map(([field, label]) => (
                        <div key={field}>
                          <dt>{label}</dt>
                          <dd>{prior[field]}</dd>
                        </div>
                      ))}
                  </dl>
                  <label>
                    历史证据摘录
                    <textarea rows={5} readOnly value={prior.excerpt} />
                  </label>
                </details>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function KnowledgeReview({
  scope,
  item,
  disabled,
  readOnly,
  onRetire,
  onMerge,
}: {
  scope: Scope;
  item: ResearchRevision;
  disabled: boolean;
  readOnly: boolean;
  onRetire: (input: DesktopOperations['research.retireDuplicate'][0]) => Promise<void>;
  onMerge: (input: DesktopOperations['research.merge'][0]) => Promise<void>;
}) {
  const [result, setResult] = useState<DesktopOperations['research.review'][1]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const retry = useRef<{ id: string; version: number; commandId: string } | null>(null);
  const mergeRetry = useRef<{ id: string; version: number; commandId: string } | null>(null);
  async function run(action: () => Promise<void>) {
    if (busy || disabled) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(
        cause === 'CONFLICT' ? '资料版本或查证状态已变更，请刷新后重新复核。' : explain(cause),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="story-history" aria-label="知识复核" aria-busy={busy}>
      <h3>知识复核</h3>
      <button
        type="button"
        disabled={busy || disabled}
        onClick={() =>
          void run(async () => {
            setResult(undefined);
            setResult(
              await workspace('research.review', { ...scope, id: item.id, version: item.version }),
            );
          })
        }
      >
        检查当前版本
      </button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p>查证状态：{statusLabel[result.status]}</p>
          {result.missing.length > 0 && (
            <p>
              未填写：
              {result.missing.map((key) => fields.find(([id]) => id === key)?.[1]).join('、')}
            </p>
          )}
          {!result.matches.length && <p>当前分支未发现同源资料。</p>}
          {!!result.matches.length && (
            <ul className="work-list">
              {result.matches.map((match) => (
                <li key={match.id}>
                  <details>
                    <summary>
                      {match.title} · 版本 {match.version} ·{' '}
                      {match.duplicate ? '重复内容' : '同源，内容不同'}
                    </summary>
                    <p>{statusLabel[match.status]}</p>
                    <label>
                      同源资料摘录
                      <textarea readOnly rows={4} value={match.excerpt} />
                    </label>
                    {Object.entries(match.citationDifferences).map(([field, difference]) => (
                      <p key={field}>
                        {field === 'creator' ? '作者' : '发布日期'}不一致：当前资料「
                        {difference.selected}」，同源资料「{difference.candidate}」。
                      </p>
                    ))}
                    {!readOnly && match.canRetire && (
                      <ConfirmButton
                        disabled={busy || disabled}
                        label={'保留此条，停用当前资料'}
                        message={`停用当前资料并保留「${match.title}」？历史版本仍可查看。`}
                        onConfirm={() => {
                          if (
                            retry.current?.id !== match.id ||
                            retry.current.version !== match.version
                          ) {
                            retry.current = {
                              id: match.id,
                              version: match.version,
                              commandId: crypto.randomUUID(),
                            };
                          }
                          void onRetire({
                            ...scope,
                            id: item.id,
                            expected: item.version,
                            retainId: match.id,
                            retainVersion: match.version,
                            commandId: retry.current.commandId,
                          });
                        }}
                      />
                    )}
                    {!readOnly && match.canMerge && (
                      <details>
                        <summary>预览合并摘录</summary>
                        <label>
                          合并后的摘录
                          <textarea
                            readOnly
                            rows={6}
                            value={`${item.excerpt}\n\n${match.excerpt}`}
                          />
                        </label>
                        <ConfirmButton
                          disabled={busy || disabled}
                          label={'确认合并'}
                          message={'合并为一条待验证资料，并停用两条原资料？历史版本仍可查看。'}
                          onConfirm={() => {
                            if (
                              mergeRetry.current?.id !== match.id ||
                              mergeRetry.current.version !== match.version
                            ) {
                              mergeRetry.current = {
                                id: match.id,
                                version: match.version,
                                commandId: crypto.randomUUID(),
                              };
                            }
                            void onMerge({
                              ...scope,
                              id: item.id,
                              expected: item.version,
                              otherId: match.id,
                              otherVersion: match.version,
                              commandId: mergeRetry.current.commandId,
                            });
                          }}
                        />
                      </details>
                    )}
                  </details>
                </li>
              ))}
            </ul>
          )}
          {result.hasMore && <p>这里只显示前 20 条同源资料。</p>}
        </>
      )}
    </section>
  );
}

function AssessmentEditor({
  item,
  disabled,
  readOnly,
  onAssess,
}: {
  item: ResearchRevision;
  disabled: boolean;
  readOnly: boolean;
  onAssess: (value: Pick<ResearchRevision, 'status' | 'confidence' | 'rationale'>) => void;
}) {
  const [status, setStatus] = useState(item.status);
  const [confidence, setConfidence] = useState(item.confidence?.toString() ?? '');
  const [rationale, setRationale] = useState(item.rationale);
  const score = confidence === '' ? null : Number(confidence);
  return (
    <form
      className="story-history"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) onAssess({ status, confidence: score, rationale: rationale.trim() });
      }}
    >
      <FormCard heading={<>资料查证</>}>
        {!readOnly && (
          <div className="work-row" role="group" aria-label="快捷核验状态">
            <button
              disabled={disabled}
              type="button"
              aria-pressed={status === 'Verified'}
              onClick={() => {
                setStatus('Verified');
                if (confidence === '') setConfidence('85');
              }}
            >
              标记已查证
            </button>
            <button
              disabled={disabled}
              type="button"
              aria-pressed={status === 'Contested'}
              onClick={() => setStatus('Contested')}
            >
              标记有争议
            </button>
            <button
              disabled={disabled}
              type="button"
              aria-pressed={status === 'Deprecated'}
              onClick={() => setStatus('Deprecated')}
            >
              标记已废弃
            </button>
          </div>
        )}
        <label>
          状态{' '}
          <select
            disabled={disabled}
            value={status}
            onChange={(event) => setStatus(event.currentTarget.value as ResearchStatus)}
          >
            {Object.entries(statusLabel).map(([value, label]) => (
              <option disabled={disabled} key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          可信度（%）{' '}
          <input
            disabled={disabled}
            type="number"
            value={confidence}
            min={0}
            max={100}
            step={1}
            required={status === 'Verified'}
            onChange={(event) => setConfidence(event.currentTarget.value)}
          />
        </label>
        <label>
          查证依据或争议理由{' '}
          <textarea
            disabled={disabled}
            value={rationale}
            rows={3}
            maxLength={1000}
            required={status !== 'Provisional'}
            onChange={(event) => setRationale(event.currentTarget.value)}
          />
        </label>
        {!readOnly && (
          <button
            disabled={
              disabled ||
              (status === item.status &&
                score === item.confidence &&
                rationale.trim() === item.rationale)
            }
          >
            保存查证版本
          </button>
        )}
      </FormCard>
    </form>
  );
}
