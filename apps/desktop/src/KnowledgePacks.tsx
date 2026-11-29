import { useConfirmAction } from './ui/ConfirmPopover';
import { useEffect, useRef, useState } from 'react';
import type {
  KnowledgeMember,
  KnowledgePack,
  KnowledgePackSummary,
  ResearchRevision,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';
import { composeKnowledgeMembers } from './knowledge-composition';

type Scope = { projectId: string; branchId: string };
type Derivatives = { member: KnowledgeMember; page: Awaited<ReturnType<typeof loadDerivatives>> };
const loadDerivatives = (scope: Scope, member: KnowledgeMember, after: string | null) =>
  workspace('research.derivatives', {
    ...scope,
    id: member.id,
    version: member.version,
    after,
    currentCandidates: true,
  });
const blank = { name: '', enabled: false, members: [] as KnowledgeMember[] };
const statuses = {
  Verified: '已查证',
  Provisional: '待验证',
  Contested: '有争议',
  Deprecated: '已废弃',
};
const fields = (pack?: KnowledgePack) =>
  pack ? { name: pack.name, enabled: pack.enabled, members: pack.members } : blank;
const latest = (
  id: string,
  version: number,
  title: string,
  status: KnowledgeMember['status'],
): KnowledgeMember => ({
  id,
  version,
  title,
  status,
  currentVersion: version,
  currentTitle: title,
  currentStatus: status,
});
const conflictKey = ({
  existing,
  incoming,
}: {
  existing: KnowledgeMember;
  incoming: KnowledgeMember;
}) => `${existing.id}:${existing.version}:${incoming.version}`;

export function KnowledgePacks({ scope, readOnly }: { scope: Scope; readOnly: boolean }) {
  const { confirmAction, renderConfirmation } = useConfirmAction();
  const [packs, setPacks] = useState<KnowledgePackSummary[]>([]);
  const [after, setAfter] = useState<string | null>(null);
  const [current, setCurrent] = useState<KnowledgePack>();
  const [history, setHistory] = useState<KnowledgePack>();
  const [evidence, setEvidence] = useState<ResearchRevision>();
  const [derivatives, setDerivatives] = useState<Derivatives>();
  const [draft, setDraft] = useState(blank);
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState<string>();
  const [notes, setNotes] = useState<ResearchRevision[]>([]);
  const [moreNotes, setMoreNotes] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [mergeSource, setMergeSource] = useState('');
  const [mergePack, setMergePack] = useState<KnowledgePack>();
  const [mergeChoices, setMergeChoices] = useState<Record<string, 'existing' | 'incoming'>>({});
  const retry = useRef<{ fingerprint: string; id: string } | undefined>(undefined);
  const dirty = JSON.stringify(draft) !== JSON.stringify(fields(current));
  const merge = mergePack && composeKnowledgeMembers(draft.members, mergePack.members);
  const { projectId, branchId } = scope;

  useEffect(() => {
    let live = true;
    void workspace('knowledge.list', { projectId, branchId, after: null })
      .then((batch) => {
        if (live) {
          setPacks(batch);
          setAfter(batch.length === 20 ? batch.at(-1)!.id : null);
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
  }, [projectId, branchId]);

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

  function select(item?: KnowledgePackSummary) {
    confirmAction(
      Boolean(dirty),
      '放弃未保存的知识包修改？',
      () => {
        void run(async () => {
          const pack =
            item &&
            (await workspace('knowledge.read', { ...scope, id: item.id, version: item.version }));
          setCurrent(pack);
          setDraft(fields(pack));
          setHistory(undefined);
          setEvidence(undefined);
          setDerivatives(undefined);
          setMergeSource('');
          setMergePack(undefined);
          setMergeChoices({});
        });
      },
      '确认放弃',
    );
  }

  async function search(more = false) {
    const term = more ? (searched ?? '') : query.trim();
    const batch = await workspace('research.search', {
      ...scope,
      query: term,
      after: more ? (notes.at(-1)?.id ?? null) : null,
    });
    setSearched(term);
    setNotes(more ? [...notes, ...batch] : batch);
    setMoreNotes(batch.length === 20);
  }

  async function save() {
    const input = {
      ...scope,
      id: current?.id ?? null,
      expected: current?.version ?? 0,
      name: draft.name,
      enabled: draft.enabled,
      members: draft.members.map(({ id, version }) => ({ id, version })),
    };
    const fingerprint = JSON.stringify(input);
    if (retry.current?.fingerprint !== fingerprint)
      retry.current = { fingerprint, id: crypto.randomUUID() };
    const pack = await workspace('knowledge.save', { ...input, commandId: retry.current.id });
    retry.current = undefined;
    setCurrent(pack);
    setDraft(fields(pack));
    setHistory(undefined);
    setNotice(`已保存版本 ${pack.version}`);
    setPacks((items) =>
      items.some((item) => item.id === pack.id)
        ? items.map((item) => (item.id === pack.id ? pack : item))
        : [pack, ...items],
    );
  }

  function setMember(member: KnowledgeMember) {
    setDraft((previous) => ({
      ...previous,
      members: previous.members.some((item) => item.id === member.id)
        ? previous.members.map((item) => (item.id === member.id ? member : item))
        : [...previous.members, member],
    }));
  }

  function openEvidence(id: string, version: number) {
    void run(async () => {
      setEvidence(undefined);
      setEvidence(await workspace('research.read', { ...scope, id, version }));
      requestAnimationFrame(() => document.getElementById('knowledge-evidence-title')?.focus());
    });
  }

  return (
    <section aria-label="知识包" aria-busy={busy} data-unsaved-work={dirty || undefined}>
      {renderConfirmation(busy)}
      <h2>知识包</h2>
      {busy && <p role="status">正在读取或保存知识包…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="story-columns">
        <div>
          {!readOnly && (
            <button type="button" disabled={busy} onClick={() => select()}>
              新建知识包
            </button>
          )}
          {!busy && !packs.length && !error && <p>此分支没有知识包。</p>}
          <ul className="story-records">
            {packs.map((pack) => (
              <li key={pack.id}>
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={pack.id === current?.id}
                  onClick={() => select(pack)}
                >
                  <span>{pack.name}</span>
                  <small>
                    版本 {pack.version} · {pack.enabled ? '启用' : '停用'}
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
                  const batch = await workspace('knowledge.list', { ...scope, after });
                  setPacks((items) => [
                    ...items,
                    ...batch.filter((entry) => !items.some((item) => item.id === entry.id)),
                  ]);
                  setAfter(batch.length === 20 ? batch.at(-1)!.id : null);
                })
              }
            >
              加载更多知识包
            </button>
          )}
        </div>
        {(current || !readOnly) && (
          <div className="story-history">
            <form
              className="story-history"
              onSubmit={(event) => {
                event.preventDefault();
                if (!readOnly && dirty && draft.name.trim() && draft.members.length) void run(save);
              }}
            >
              <label>
                名称
                <input
                  required
                  maxLength={120}
                  disabled={busy || readOnly}
                  value={draft.name}
                  onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  disabled={busy || readOnly}
                  onChange={(event) => setDraft({ ...draft, enabled: event.currentTarget.checked })}
                />{' '}
                优先检索当前已查证资料
              </label>
              <h3>包内资料 · {draft.members.length} / 24</h3>
              <ul className="work-list">
                {draft.members.map((member) => (
                  <li key={member.id}>
                    <div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openEvidence(member.id, member.version)}
                      >
                        {member.title} · 固定版本 {member.version} · {statuses[member.status]}
                      </button>
                      {member.currentVersion !== member.version && (
                        <div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openEvidence(member.id, member.currentVersion)}
                          >
                            当前：{member.currentTitle} · 版本 {member.currentVersion} ·{' '}
                            {statuses[member.currentStatus]}
                          </button>
                        </div>
                      )}
                      <small>
                        {dirty ? '保存后：' : ''}
                        {!draft.enabled
                          ? '知识包停用'
                          : member.currentVersion !== member.version
                            ? '保留旧版，不参与优先检索'
                            : member.currentStatus !== 'Verified'
                              ? '未查证通过，不参与优先检索'
                              : '可优先检索'}
                      </small>
                    </div>
                    {!readOnly && member.currentVersion !== member.version && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          setMember(
                            latest(
                              member.id,
                              member.currentVersion,
                              member.currentTitle,
                              member.currentStatus,
                            ),
                          )
                        }
                      >
                        改用当前版本
                      </button>
                    )}
                    {member.currentStatus === 'Deprecated' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            setDerivatives({
                              member,
                              page: await loadDerivatives(scope, member, null),
                            });
                          })
                        }
                      >
                        查看衍生资料
                      </button>
                    )}
                    {!readOnly && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          setDraft({
                            ...draft,
                            members: draft.members.filter((item) => item.id !== member.id),
                          })
                        }
                      >
                        移出
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {!readOnly && (
                <button disabled={busy || !dirty || !draft.name.trim() || !draft.members.length}>
                  保存知识包版本
                </button>
              )}
            </form>
            {derivatives &&
              draft.members.some(
                (member) =>
                  member.id === derivatives.member.id &&
                  member.version === derivatives.member.version,
              ) && (
                <section className="story-history" aria-label="衍生资料">
                  <div className="work-row">
                    <h3>{derivatives.member.title}的衍生资料</h3>
                    <button type="button" disabled={busy} onClick={() => setDerivatives(undefined)}>
                      关闭
                    </button>
                  </div>
                  {!derivatives.page.items.length && <p>没有可用的衍生资料。</p>}
                  <ul className="work-list">
                    {derivatives.page.items.map(({ id, version, title, status }) => {
                      const existing = draft.members.find((member) => member.id === id);
                      return (
                        <li key={id}>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openEvidence(id, version)}
                          >
                            {title} · 版本 {version} · {statuses[status]}
                          </button>
                          {!readOnly && (
                            <button
                              type="button"
                              disabled={
                                busy ||
                                existing?.version === version ||
                                (!existing && draft.members.length >= 24)
                              }
                              onClick={() => setMember(latest(id, version, title, status))}
                            >
                              {existing?.version === version
                                ? '已加入'
                                : existing
                                  ? '更新引用版本'
                                  : '加入知识包草稿'}
                            </button>
                          )}
                          {!readOnly && (!existing || existing.version === version) && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                const next = latest(id, version, title, status);
                                setDraft((previous) => ({
                                  ...previous,
                                  members: existing
                                    ? previous.members.filter(
                                        (member) => member.id !== derivatives.member.id,
                                      )
                                    : previous.members.map((member) =>
                                        member.id === derivatives.member.id ? next : member,
                                      ),
                                }));
                                setDerivatives(undefined);
                              }}
                            >
                              替换废弃引用
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {derivatives.page.next && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const page = await loadDerivatives(
                            scope,
                            derivatives.member,
                            derivatives.page.next,
                          );
                          setDerivatives({
                            ...derivatives,
                            page: { ...page, items: [...derivatives.page.items, ...page.items] },
                          });
                        })
                      }
                    >
                      加载更多衍生资料
                    </button>
                  )}
                </section>
              )}
            {!readOnly && packs.some(({ id }) => id !== current?.id) && (
              <details className="story-history">
                <summary>合并知识包资料</summary>
                <label>
                  来源知识包
                  <select
                    value={mergeSource}
                    disabled={busy}
                    onChange={(event) => {
                      setMergeSource(event.currentTarget.value);
                      setMergePack(undefined);
                      setMergeChoices({});
                    }}
                  >
                    <option value="">请选择</option>
                    {packs
                      .filter(({ id }) => id !== current?.id)
                      .map((pack) => (
                        <option key={pack.id} value={pack.id}>
                          {pack.name} · 版本 {pack.version}
                        </option>
                      ))}
                  </select>
                </label>
                <button
                  type="button"
                  disabled={busy || !mergeSource}
                  onClick={() =>
                    void run(async () => {
                      const source = packs.find(({ id }) => id === mergeSource);
                      if (!source || source.id === current?.id) return;
                      setMergePack(
                        await workspace('knowledge.read', {
                          ...scope,
                          id: source.id,
                          version: source.version,
                        }),
                      );
                      setMergeChoices({});
                    })
                  }
                >
                  读取待合并资料
                </button>
                {mergePack && merge && (
                  <>
                    <p>
                      {mergePack.name} · 来源版本 {mergePack.version} · 合并后{' '}
                      {merge.members.length} / 24 项
                    </p>
                    {merge.members.length > 24 && <p role="alert">合并后超出 24 项上限。</p>}
                    {merge.conflicts.map((conflict) => {
                      const { existing, incoming } = conflict;
                      const key = conflictKey(conflict);
                      return (
                        <div key={key} className="work-row">
                          <label>
                            {existing.title}
                            <select
                              value={mergeChoices[key] ?? ''}
                              disabled={busy}
                              onChange={(event) => {
                                const choice = event.currentTarget.value;
                                if (choice === 'existing' || choice === 'incoming') {
                                  setMergeChoices((previous) => ({ ...previous, [key]: choice }));
                                }
                              }}
                            >
                              <option value="" disabled>
                                选择保留的版本
                              </option>
                              <option value="existing">
                                当前草稿：版本 {existing.version} · {statuses[existing.status]}
                              </option>
                              <option value="incoming">
                                来源包：版本 {incoming.version} · {statuses[incoming.status]}
                              </option>
                            </select>
                          </label>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openEvidence(existing.id, existing.version)}
                          >
                            查看当前版本
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openEvidence(incoming.id, incoming.version)}
                          >
                            查看来源版本
                          </button>
                        </div>
                      );
                    })}
                    <button
                      type="button"
                      disabled={
                        busy ||
                        merge.members.length > 24 ||
                        merge.conflicts.some((conflict) => !mergeChoices[conflictKey(conflict)])
                      }
                      onClick={() => {
                        const replacements = new Map(
                          merge.conflicts
                            .filter(
                              (conflict) => mergeChoices[conflictKey(conflict)] === 'incoming',
                            )
                            .map(({ incoming }) => [incoming.id, incoming]),
                        );
                        setDraft({
                          ...draft,
                          members: merge.members.map(
                            (member) => replacements.get(member.id) ?? member,
                          ),
                        });
                        setMergePack(undefined);
                        setMergeChoices({});
                      }}
                    >
                      合并到草稿
                    </button>
                  </>
                )}
              </details>
            )}
            {evidence && (
              <section className="story-history" aria-labelledby="knowledge-evidence-title">
                <div className="work-row">
                  <h3 id="knowledge-evidence-title" tabIndex={-1}>
                    {evidence.title} · 版本 {evidence.version}
                  </h3>
                  <button type="button" onClick={() => setEvidence(undefined)}>
                    关闭资料
                  </button>
                </div>
                <p>
                  {[
                    evidence.source,
                    evidence.creator,
                    evidence.published,
                    statuses[evidence.status],
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {evidence.url && (
                  <label>
                    出处网址
                    <input readOnly value={evidence.url} />
                  </label>
                )}
                <label>
                  摘录
                  <textarea readOnly rows={6} value={evidence.excerpt} />
                </label>
                {evidence.rationale && <p>查证理由：{evidence.rationale}</p>}
              </section>
            )}
            {!readOnly && (
              <form
                className="story-history"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(() => search());
                }}
              >
                <label>
                  查找研究资料
                  <input
                    maxLength={160}
                    value={query}
                    disabled={busy}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                  />
                </label>
                <button disabled={busy}>检索资料</button>
                {searched !== undefined && !notes.length && <p>没有匹配的研究资料。</p>}
                <ul className="work-list">
                  {notes.map(({ id, version, title, status }) => {
                    const previous = draft.members.find((item) => item.id === id);
                    return (
                      <li key={id}>
                        <span>
                          {title} · 版本 {version} · {statuses[status]}
                        </span>
                        <button
                          type="button"
                          disabled={
                            busy ||
                            previous?.version === version ||
                            (!previous && draft.members.length >= 24)
                          }
                          onClick={() => setMember(latest(id, version, title, status))}
                        >
                          {previous?.version === version
                            ? '已加入'
                            : previous
                              ? '更新引用版本'
                              : '加入知识包'}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {moreNotes && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run(() => search(true))}
                  >
                    加载更多资料
                  </button>
                )}
              </form>
            )}
            {current && current.version > 1 && (
              <section className="story-history" aria-label="知识包历史">
                <button
                  type="button"
                  disabled={busy || history?.version === 1}
                  onClick={() =>
                    void run(async () => {
                      setHistory(
                        await workspace('knowledge.read', {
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
                    <p>
                      {history.name} · 版本 {history.version} · {history.enabled ? '启用' : '停用'}
                    </p>
                    <ul>
                      {history.members.map((member) => (
                        <li key={member.id}>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openEvidence(member.id, member.version)}
                          >
                            {member.title} · 版本 {member.version} · {statuses[member.status]}
                          </button>
                        </li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      disabled={busy || history.version >= current.version - 1}
                      onClick={() =>
                        void run(async () => {
                          setHistory(
                            await workspace('knowledge.read', {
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
