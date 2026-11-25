import { useEffect, useRef, useState } from 'react';
import type {
  Project,
  ResearchRevision,
  StoryKind,
} from '../../../packages/shared-types/desktop-workspace';
import { SearchIcon } from './NarrativeIcons';
import { explain, workspace } from './workspace-api';
import { recordHref, storyKindLabels, storyRoute } from './workspace-navigation';

type StoryHit = {
  id: string;
  version: number;
  title: string;
  kind: StoryKind;
};

type Props = {
  projectId?: string;
  branchId?: string;
  scopeLabel?: string;
  projects: Project[];
  busy: boolean;
  onProject: (item: Project) => void;
};

export function SpatialSearch({
  projectId,
  branchId,
  scopeLabel,
  projects,
  busy,
  onProject,
}: Props) {
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [storyHits, setStoryHits] = useState<StoryHit[]>([]);
  const [researchHits, setResearchHits] = useState<ResearchRevision[]>([]);
  const request = useRef(0);

  useEffect(() => {
    ++request.current;
    setAppliedQuery('');
    setStoryHits([]);
    setResearchHits([]);
    setError('');
    setSearching(false);
  }, [projectId, branchId]);

  const trimmed = query.trim();
  const activeQuery = appliedQuery.toLocaleLowerCase();
  const matchedProjects = activeQuery
    ? projects.filter((item) => item.name.toLocaleLowerCase().includes(activeQuery))
    : [];

  function clear() {
    ++request.current;
    setQuery('');
    setAppliedQuery('');
    setStoryHits([]);
    setResearchHits([]);
    setError('');
    setSearching(false);
  }

  async function submit() {
    const keyword = query.trim();
    if (!keyword) {
      clear();
      return;
    }
    const id = ++request.current;
    setAppliedQuery(keyword);
    setError('');
    if (!projectId || !branchId) {
      setStoryHits([]);
      setResearchHits([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    try {
      const [stories, research] = await Promise.all([
        workspace('story.search', {
          projectId,
          branchId,
          query: keyword,
          after: null,
          kind: null,
        }),
        workspace('research.search', {
          projectId,
          branchId,
          query: keyword,
          after: null,
        }),
      ]);
      if (request.current !== id) return;
      setStoryHits(stories.items);
      setResearchHits(research);
    } catch (cause) {
      if (request.current !== id) return;
      setStoryHits([]);
      setResearchHits([]);
      setError(explain(cause));
    } finally {
      if (request.current === id) setSearching(false);
    }
  }

  const hasResults =
    matchedProjects.length > 0 || storyHits.length > 0 || researchHits.length > 0;

  return (
    <section className="spatial-search" aria-label="空间检索" aria-busy={searching}>
      <form
        className="work-row"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="spatial-search-input-wrap">
          <span className="sr-only">检索当前范围</span>
          <SearchIcon />
          <input
            type="search"
            value={query}
            maxLength={120}
            disabled={busy}
            placeholder="检索当前范围：作品名、故事对象或研究资料…"
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
        <button type="submit" disabled={busy || searching || !trimmed}>
          {searching ? '检索中…' : '检索'}
        </button>
        {(query || appliedQuery) && (
          <button type="button" disabled={busy || searching} onClick={clear}>
            清除
          </button>
        )}
      </form>
      {error && <p role="alert">{error}</p>}
      {appliedQuery && !searching && !error && (
        <div className="spatial-objects">
          <p className="work-note">
            检索「{appliedQuery}」
            {scopeLabel ? ` · 作用域：${scopeLabel}` : ' · 未选定分支，仅匹配作品名称'}
          </p>
          {!hasResults && <p className="work-note">未找到匹配的作品或当前分支记录。</p>}
          {matchedProjects.length > 0 && (
            <div className="spatial-object-group">
              <span>作品（{matchedProjects.length}）</span>
              <ul className="work-list">
                {matchedProjects.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      disabled={busy || item.id === projectId}
                      onClick={() => onProject(item)}
                    >
                      {item.name}
                      {item.archived ? '（已归档）' : ''}
                      {item.id === projectId ? ' · 当前作品' : ''}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {projectId && branchId && storyHits.length > 0 && (
            <div className="spatial-object-group">
              <span>故事对象（{storyHits.length}）</span>
              <ul className="work-list">
                {storyHits.map((item) => (
                  <li key={`${item.id}:${item.version}`}>
                    <a
                      href={recordHref(storyRoute[item.kind], {
                        id: item.id,
                        version: item.version,
                        projectId,
                        branchId,
                      })}
                    >
                      {storyKindLabels[item.kind]} · {item.title} · 版本 {item.version}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {projectId && branchId && researchHits.length > 0 && (
            <div className="spatial-object-group">
              <span>研究资料（{researchHits.length}）</span>
              <ul className="work-list">
                {researchHits.map((item) => (
                  <li key={`${item.id}:${item.version}`}>
                    <a
                      href={recordHref('research', {
                        id: item.id,
                        version: item.version,
                        projectId,
                        branchId,
                      })}
                    >
                      {item.title} · 版本 {item.version}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
