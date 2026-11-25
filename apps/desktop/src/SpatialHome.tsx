import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Branch, CommandBranchOverview, Project } from '../../../packages/shared-types/desktop-workspace';
import { navigation, type WorkspacePage } from './workspace-navigation';
import { SpatialObjects } from './SpatialObjects';
import { SpatialSearch } from './SpatialSearch';
import { OnboardingGuide } from './OnboardingGuide';
import { workspace } from './workspace-api';
import {
  detectSpatialFallback,
  probeWebGLAvailable,
  SPATIAL_VIEWPOINTS,
  type SpatialDomainId,
  type SpatialViewpointId,
} from './spatial-capabilities';

const domains = [
  {
    id: 'works',
    title: '作品',
    subtitle: '作品库、设定、人物、剧情与审批',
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
  { id: 'knowledge', title: '知识', subtitle: '研究资料、查证与知识包', links: ['research', 'extensions'] },
  { id: 'creation', title: '创作', subtitle: '创意蓝图与三栏写作工作台', links: ['studio', 'writing'] },
  { id: 'intelligence', title: '智能', subtitle: 'Command Center、Agent、顾问与记忆', links: ['command', 'agents', 'advisor', 'memory'] },
  { id: 'experience', title: '经验与风格', subtitle: '四层风格档案与协同演进', links: ['style', 'settings'] },
] as const satisfies ReadonlyArray<{ id: SpatialDomainId; title: string; subtitle: string; links: readonly WorkspacePage[] }>;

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
  const [reducedMotion, setReducedMotion] = useState(() =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const [webglAvailable] = useState(() => probeWebGLAvailable());
  const lowPerformance =
    typeof navigator !== 'undefined' &&
    ((typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency <= 2) ||
      ('deviceMemory' in navigator &&
        typeof (navigator as Navigator & { deviceMemory?: number }).deviceMemory === 'number' &&
        ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 2));
  const fallback = detectSpatialFallback({ compact, reducedMotion, lowPerformance, webglAvailable });
  const layout = preferredLayout ?? fallback.defaultLayout;
  const [selected, setSelected] = useState<SpatialDomainId>();
  const [viewpoint, setViewpoint] = useState<SpatialViewpointId>('overview');
  const [snapshot, setSnapshot] = useState<CommandBranchOverview[]>();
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
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setCompact(media.matches);
    const syncMotion = () => setReducedMotion(motion.matches);
    media.addEventListener('change', sync);
    motion.addEventListener('change', syncMotion);
    return () => {
      media.removeEventListener('change', sync);
      motion.removeEventListener('change', syncMotion);
    };
  }, []);

  useEffect(() => {
    if (!active || !visible) {
      setSnapshot(undefined);
      return;
    }
    let mounted = true;
    void workspace('runtime.overview', {})
      .then((rows) => {
        if (mounted) setSnapshot(rows);
      })
      .catch(() => {
        if (mounted) setSnapshot(undefined);
      });
    return () => {
      mounted = false;
    };
  }, [active, visible, projectId, branchId]);

  const activeBranchSnapshot = snapshot?.find(
    (item) => item.projectId === projectId && item.branchId === branchId,
  );
  const totalApprovals = activeBranchSnapshot
    ? activeBranchSnapshot.approvals
    : (snapshot?.reduce((sum, item) => sum + item.approvals, 0) ?? 0);
  const totalWorkflows = activeBranchSnapshot
    ? activeBranchSnapshot.running + activeBranchSnapshot.queued + activeBranchSnapshot.reviewing
    : (snapshot?.reduce((sum, item) => sum + item.running + item.queued + item.reviewing, 0) ?? 0);

  function selectViewpoint(id: SpatialViewpointId) {
    const preset = SPATIAL_VIEWPOINTS.find((item) => item.id === id) ?? SPATIAL_VIEWPOINTS[0];
    setViewpoint(preset.id);
    setCamera(preset.camera);
    setSelected(preset.id === 'overview' ? undefined : preset.id);
  }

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
      selectViewpoint('overview');
    } else if (['1', '2', '3', '4', '5'].includes(event.key)) {
      const targetView = SPATIAL_VIEWPOINTS.find((item) => item.shortcut === event.key);
      if (targetView) {
        event.preventDefault();
        selectViewpoint(targetView.id);
      }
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
            空间视图
          </button>
          <button aria-pressed={layout === 'list'} onClick={() => setPreferredLayout('list')}>
            2D 列表（等价）
          </button>
        </div>
        <div className="work-row" role="group" aria-label="五域视角快捷切换">
          {SPATIAL_VIEWPOINTS.map((vp) => (
            <button
              key={vp.id}
              type="button"
              aria-pressed={viewpoint === vp.id}
              onClick={() => selectViewpoint(vp.id)}
            >
              {vp.label}
            </button>
          ))}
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
      {fallback.reason && !preferredLayout && (
        <p className="workbench-editor-footer" role="status">{fallback.reason}</p>
      )}
      {active && projects.length === 0 && (
        <OnboardingGuide hasProject={false} projectSelected={false} />
      )}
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
                <strong>NovelOS 核心中枢</strong>
                <span title={scopeLabel}>{scopeLabel ?? '未选择作品'}</span>
                {active && snapshot && (
                  <small>
                    {projects.length} 部作品 · 待审批 {totalApprovals} · 活动工作流 {totalWorkflows}
                  </small>
                )}
              </div>
              <nav aria-label="创作领域" onKeyDown={moveFocus}>
                {domains.map(({ id, title, subtitle }) => {
                  const badge =
                    !active || !snapshot
                      ? null
                      : id === 'works'
                        ? `${projects.length} 作品 · ${totalApprovals} 待批`
                        : id === 'intelligence'
                          ? `${totalWorkflows} 活动任务`
                          : null;
                  return (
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
                      onClick={() => selectViewpoint(id)}
                      onDoubleClick={() => firstDetailLink.current?.focus()}
                      title={subtitle}
                    >
                      <span>{title}</span>
                      {badge && <small className="spatial-anchor-badge">{badge}</small>}
                    </button>
                  );
                })}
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
