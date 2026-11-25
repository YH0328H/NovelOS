import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Branch, Project } from '../../../packages/shared-types/desktop-workspace';
import { navigation, type WorkspacePage } from './workspace-navigation';
import { SpatialObjects } from './SpatialObjects';
import { SpatialSearch } from './SpatialSearch';

const domains = [
  {
    id: 'works',
    title: '作品',
    links: [
      'projects',
      'world',
      'characters',
      'plot',
      'timeline',
      'writing',
      'approvals',
      'outcomes',
    ],
  },
  { id: 'knowledge', title: '知识', links: ['research'] },
  { id: 'creation', title: '创作', links: ['studio', 'writing'] },
  { id: 'intelligence', title: '智能', links: ['command', 'agents', 'advisor', 'memory'] },
  { id: 'experience', title: '经验与风格', links: ['style'] },
] as const satisfies ReadonlyArray<{ id: string; title: string; links: readonly WorkspacePage[] }>;

type Props = {
  visible: boolean;
  active: boolean;
  scopeLabel?: string;
  projects: Project[];
  branches: Branch[];
  branchId?: string;
  projectId?: string;
  busy: boolean;
  onProject: (item: Project) => void;
  onBranch: (item: Branch) => void;
};

const compactQuery = '(max-width: 899px), (max-height: 619px)';
const initialCamera = { x: 0, y: 0, zoom: 1 };
type Camera = typeof initialCamera;
type Point = { x: number; y: number };

function zoomCamera(camera: Camera, factor: number, origin: Point): Camera {
  const zoom = Math.min(2.4, Math.max(0.6, camera.zoom * factor));
  const ratio = zoom / camera.zoom;
  return {
    zoom,
    x: origin.x - (origin.x - camera.x) * ratio,
    y: origin.y - (origin.y - camera.y) * ratio,
  };
}

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
  const current = buttons.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  const next = {
    Home: 0,
    End: buttons.length - 1,
    ArrowLeft: (current + buttons.length - 1) % buttons.length,
    ArrowUp: (current + buttons.length - 1) % buttons.length,
    ArrowRight: (current + 1) % buttons.length,
    ArrowDown: (current + 1) % buttons.length,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  buttons[next]?.focus();
}

export function SpatialHome({
  visible,
  active,
  scopeLabel,
  projects,
  branches,
  branchId,
  projectId,
  busy,
  onProject,
  onBranch,
}: Props) {
  const [preferredLayout, setPreferredLayout] = useState<'space' | 'list'>();
  const [compact, setCompact] = useState(() => window.matchMedia(compactQuery).matches);
  const layout = preferredLayout ?? (compact ? 'list' : 'space');
  const [selected, setSelected] = useState<(typeof domains)[number]['id']>();
  const [query, setQuery] = useState('');
  const [camera, setCamera] = useState(initialCamera);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointer: number; start: Point; previous: Point; moved: boolean }>(null);
  const home = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const firstDetailLink = useRef<HTMLAnchorElement>(null);
  const returnFocus = useRef<HTMLElement>(null);
  const anchors = useRef(new Map<string, HTMLButtonElement>());
  const domain = domains.find(({ id }) => id === selected);
  const visibleProjects = projects.filter(({ name }) =>
    name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );

  useEffect(() => {
    const media = window.matchMedia(compactQuery);
    const sync = () => setCompact(media.matches);
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (visible && returnFocus.current) {
      const origin = returnFocus.current;
      returnFocus.current = null;
      const fallback = selected ? anchors.current.get(selected) : undefined;
      (home.current?.contains(origin) && !origin.closest('[hidden]') ? origin : fallback)?.focus();
    }
  }, [visible, selected]);

  useEffect(() => {
    const surface = viewport.current;
    if (!surface || !visible || layout !== 'space') return;
    function onWheel(event: WheelEvent) {
      if (!surface || event.ctrlKey || event.metaKey || !event.deltaY) return;
      event.preventDefault();
      const bounds = surface.getBoundingClientRect();
      zoomAt(event.deltaY < 0 ? 1.1 : 1 / 1.1, {
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      });
    }
    surface.addEventListener('wheel', onWheel, { passive: false });
    return () => surface.removeEventListener('wheel', onWheel);
  }, [layout, visible]);

  function zoomAt(factor: number, origin?: Point) {
    const surface = viewport.current;
    if (!surface) return;
    const pivot = origin ?? { x: surface.clientWidth / 2, y: surface.clientHeight / 2 };
    setCamera((current) => zoomCamera(current, factor, pivot));
  }

  function panBy(x: number, y: number) {
    setCamera((current) => ({ ...current, x: current.x + x, y: current.y + y }));
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      drag.current ||
      !(event.target instanceof Element) ||
      event.target.closest('button, a, .spatial-core')
    )
      return;
    const start = { x: event.clientX, y: event.clientY };
    drag.current = { pointer: event.pointerId, start, previous: start, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const point = { x: event.clientX, y: event.clientY };
    if (!current.moved) {
      if (Math.hypot(point.x - current.start.x, point.y - current.start.y) <= 6) return;
      current.moved = true;
      setDragging(true);
    }
    panBy(point.x - current.previous.x, point.y - current.previous.y);
    current.previous = point;
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
  }

  function closeDetail() {
    if (selected) anchors.current.get(selected)?.focus();
    setSelected(undefined);
  }

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (layout !== 'space' || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === '+' || event.key === '=' || event.key === '-') {
      const bounds = event.currentTarget.getBoundingClientRect();
      const focused =
        event.target instanceof HTMLButtonElement
          ? event.target.getBoundingClientRect()
          : undefined;
      event.preventDefault();
      zoomAt(
        event.key === '-' ? 1 / 1.1 : 1.1,
        focused
          ? {
              x: focused.left + focused.width / 2 - bounds.left,
              y: focused.top + focused.height / 2 - bounds.top,
            }
          : undefined,
      );
    } else if (event.key === '0') {
      event.preventDefault();
      setCamera(initialCamera);
    } else if (event.target === event.currentTarget) {
      const delta = {
        ArrowLeft: [32, 0],
        ArrowRight: [-32, 0],
        ArrowUp: [0, 32],
        ArrowDown: [0, -32],
      }[event.key];
      if (delta) {
        event.preventDefault();
        panBy(delta[0], delta[1]);
      }
    }
  }

  return (
    <div
      ref={home}
      className="spatial-home"
      hidden={!visible}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.key !== 'Escape' || !selected) return;
        event.preventDefault();
        closeDetail();
      }}
      onClick={(event) => {
        const target =
          event.target instanceof Element
            ? event.target.closest<HTMLAnchorElement>('a[href^="#/"]')
            : null;
        if (
          target &&
          event.button === 0 &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !event.shiftKey
        ) {
          returnFocus.current = target;
        }
      }}
    >
      <div className="work-row spatial-toolbar" aria-label="空间工具栏">
        <div className="work-row" role="group" aria-label="导航布局">
          <button aria-pressed={layout === 'space'} onClick={() => setPreferredLayout('space')}>
            空间
          </button>
          <button aria-pressed={layout === 'list'} onClick={() => setPreferredLayout('list')}>
            列表
          </button>
        </div>
        <label>
          作品{' '}
          <select
            value={projectId ?? ''}
            disabled={!active || busy || !projects.length}
            onChange={(event) => {
              const next = projects.find(({ id }) => id === event.currentTarget.value);
              if (next) onProject(next);
            }}
          >
            <option value="" disabled>选择作品</option>
            {projects.map((item) => (
              <option key={item.id} value={item.id}>{item.name}{item.archived ? '（已归档）' : ''}</option>
            ))}
          </select>
        </label>
        {branches.length > 0 && (
          <label>
            分支{' '}
            <select
              disabled={busy}
              value={branchId ?? ''}
              onChange={(event) => {
                const next = branches.find(({ id }) => id === event.target.value);
                if (next) onBranch(next);
              }}
            >
              {branches.map(({ id, name }) => (
                <option value={id} key={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        <a href="#/projects">进入作品库</a>
        <a href="#/command">Command Center</a>
      </div>
      <SpatialSearch
        projectId={projectId}
        branchId={branchId}
        scopeLabel={scopeLabel}
        projects={projects}
        busy={busy}
        onProject={onProject}
      />
      <div className={`spatial-stage${domain ? ' spatial-stage-detail' : ''}`}>
        <div className={`spatial-atlas spatial-${layout}`}>
          {layout === 'space' && (
            <div className="spatial-controls" role="group" aria-label="空间取景控制">
              <button type="button" aria-label="缩小空间" onClick={() => zoomAt(1 / 1.1)}>
                −
              </button>
              <output aria-live="off">{Math.round(camera.zoom * 100)}%</output>
              <button type="button" aria-label="放大空间" onClick={() => zoomAt(1.1)}>
                +
              </button>
              <button type="button" onClick={() => setCamera(initialCamera)}>
                重置取景
              </button>
            </div>
          )}
          <div
            ref={viewport}
            className={
              layout === 'space' ? `spatial-pan${dragging ? ' is-dragging' : ''}` : undefined
            }
            tabIndex={layout === 'space' ? 0 : undefined}
            role={layout === 'space' ? 'group' : undefined}
            aria-label={layout === 'space' ? '空间取景，方向键平移，加减键缩放，0 重置' : undefined}
            onKeyDown={onKey}
            onPointerDown={layout === 'space' ? startDrag : undefined}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onLostPointerCapture={endDrag}
            onFocus={(event) => {
              if (layout !== 'space' || !(event.target instanceof HTMLButtonElement)) return;
              const frame = event.currentTarget.getBoundingClientRect();
              const anchor = event.target.getBoundingClientRect();
              const inset = 8;
              const x =
                Math.max(0, frame.left + inset - anchor.left) +
                Math.min(0, frame.right - inset - anchor.right);
              const y =
                Math.max(0, frame.top + inset - anchor.top) +
                Math.min(0, frame.bottom - inset - anchor.bottom);
              if (x || y) panBy(x, y);
            }}
          >
            <div
              className="spatial-scene"
              style={
                layout === 'space'
                  ? {
                      transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`,
                    }
                  : undefined
              }
            >
              {layout === 'space' && (
                <svg
                  className="spatial-guides"
                  viewBox="0 0 1000 500"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path d="M500 255L270 160M500 255L250 340M500 255L520 95M500 255L750 170M500 255L740 350" />
                </svg>
              )}
              <div className="spatial-core">
                <strong>NovelOS</strong>
                <span title={scopeLabel}>{scopeLabel ?? '未选择作品'}</span>
              </div>
              <nav aria-label="创作领域" onKeyDown={moveFocus}>
                {domains.map(({ id, title }) => (
                  <button
                    key={id}
                    className={`spatial-anchor spatial-anchor-${id}`}
                    type="button"
                    ref={(element) => {
                      if (element) anchors.current.set(id, element);
                      else anchors.current.delete(id);
                    }}
                    aria-pressed={id === selected}
                    aria-controls="spatial-detail"
                    onClick={() => setSelected(id)}
                    onDoubleClick={() => firstDetailLink.current?.focus()}
                  >
                    {title}
                  </button>
                ))}
              </nav>
            </div>
          </div>
        </div>
        <aside
          id="spatial-detail"
          className="spatial-detail"
          hidden={!domain}
          aria-label="领域详情"
        >
          {domain && (
            <>
              <div className="work-row">
                <h2>{domain.title}</h2>
                <button type="button" onClick={closeDetail}>
                  关闭详情
                </button>
              </div>
              {domain.links.length > 0 && (
                <ul className="work-list">
                  {domain.links.map((id, index) => (
                    <li key={id}>
                      <a ref={index === 0 ? firstDetailLink : undefined} href={`#/${id}`}>
                        {navigation.find(([route]) => route === id)?.[1]}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              {domain.id === 'works' &&
                (active ? (
                  <>
                    <label>
                      筛选作品{' '}
                      <input
                        type="search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                    </label>
                    {visibleProjects.length === 0 && (
                      <p>{projects.length ? '没有匹配的作品。' : '尚无作品。'}</p>
                    )}
                    <ul className="work-list">
                      {visibleProjects.map((item) => (
                        <li key={item.id}>
                          <button disabled={busy} onClick={() => onProject(item)}>
                            {item.name}
                          </button>
                          {item.archived && <span>已归档</span>}
                        </li>
                      ))}
                    </ul>
                    {projectId && branchId && (
                      <SpatialObjects
                        key={`${projectId}:${branchId}`}
                        projectId={projectId}
                        branchId={branchId}
                        visible={visible}
                      />
                    )}
                  </>
                ) : (
                  <p>作者会话未连接。</p>
                ))}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
