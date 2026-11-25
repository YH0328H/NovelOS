import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type {
  Branch,
  CommandBranchOverview,
  Project,
  StoryDraftRevision,
} from '../../../packages/shared-types/desktop-workspace';
import {
  initializeForceNodes,
  ORBIT_RADII,
  stepForceSimulation,
  type ForceGraphLink,
  type ForceGraphNode,
  type ForceGraphNodeInput,
  type GraphNodeStatus,
  type GraphOrbit,
} from './force-graph';
import { SearchIcon } from './NarrativeIcons';
import { recordHref, storyKindLabels, storyRoute } from './workspace-navigation';
import { SpatialSearch } from './SpatialSearch';
import { OnboardingGuide } from './OnboardingGuide';
import { workspace } from './workspace-api';
import { detectSpatialFallback, probeWebGLAvailable } from './spatial-capabilities';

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

function statusFill(status: GraphNodeStatus, orbit: GraphOrbit): string {
  if (status === 'pending_approval') return '#FBBF24';
  if (status === 'active_task') return '#22D3EE';
  if (status === 'error') return '#F87171';
  if (orbit === 0) return '#22D3EE';
  if (orbit === 1) return '#E2E8F0';
  if (orbit === 2) return '#94A3B8';
  return '#64748B';
}

function statusHalo(status: GraphNodeStatus, selected: boolean): string {
  if (selected) return '#22D3EE';
  if (status === 'pending_approval') return '#FBBF24';
  if (status === 'error') return '#F87171';
  return '#22D3EE';
}

function statusLabel(status: GraphNodeStatus): string {
  if (status === 'pending_approval') return '待审批';
  if (status === 'active_task') return '有活动任务';
  if (status === 'error') return '出错';
  return '正常';
}

const ORBIT_META: Record<GraphOrbit, string> = {
  0: '中枢 · 当前作品',
  1: 'ORBIT 01 · 人物 / 世界实体 / 故事线',
  2: 'ORBIT 02 · 章节 / 叙事事件',
  3: 'ORBIT 03 · 伏笔 / 知识记录',
};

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
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const [webglAvailable] = useState(() => probeWebGLAvailable());
  const fallback = detectSpatialFallback({
    compact,
    reducedMotion,
    lowPerformance: false,
    webglAvailable,
  });
  const layout = preferredLayout ?? fallback.defaultLayout;

  const [searchOpen, setSearchOpen] = useState(false);
  const [nodes, setNodes] = useState<ForceGraphNode[]>([]);
  const [links, setLinks] = useState<ForceGraphLink[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const [hoveredId, setHoveredId] = useState<string>();
  const [camera, setCamera] = useState({ x: 0, y: 0, zoom: 1 });
  const [panning, setPanning] = useState(false);

  const svgRef = useRef<SVGSVGElement>(null);
  const nodesRef = useRef<ForceGraphNode[]>([]);
  const linksRef = useRef<ForceGraphLink[]>([]);
  const alphaRef = useRef(0);
  const rafRef = useRef(0);
  const dragNodeRef = useRef<{ id: string; moved: boolean; startX: number; startY: number } | null>(
    null,
  );
  const panRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null);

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

  function reheat(initialAlpha = 0.85) {
    alphaRef.current = Math.max(alphaRef.current, initialAlpha);
    if (rafRef.current) return;
    const tick = () => {
      const energy = stepForceSimulation(nodesRef.current, linksRef.current, alphaRef.current);
      alphaRef.current *= 0.985;
      setNodes([...nodesRef.current]);
      if ((energy > 0.08 && alphaRef.current > 0.04) || dragNodeRef.current) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = 0;
        alphaRef.current = 0;
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // Build real 3-orbit force-directed neural graph from backend data
  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    setSelectedId(undefined);
    setHoveredId(undefined);
    setLoadError('');

    const currentProject = projects.find((item) => item.id === projectId);
    const coreLabel = currentProject ? currentProject.name : '叙事测绘中枢';

    async function loadGraph() {
      setLoading(true);
      const inputs: ForceGraphNodeInput[] = [];
      const graphLinks: ForceGraphLink[] = [];
      let coreStatus: GraphNodeStatus = 'default';
      let branchSnap: CommandBranchOverview | undefined;

      try {
        if (active) {
          const overviewRows = await workspace('runtime.overview', {});
          branchSnap = overviewRows.find(
            (r) => r.projectId === projectId && r.branchId === branchId,
          );
          const pendingApprovals = branchSnap
            ? branchSnap.approvals
            : overviewRows.reduce((sum, r) => sum + r.approvals, 0);
          const activeTasks = branchSnap
            ? branchSnap.running + branchSnap.queued + branchSnap.reviewing
            : overviewRows.reduce((sum, r) => sum + r.running + r.queued + r.reviewing, 0);
          if (activeTasks > 0) coreStatus = 'active_task';
          else if (pendingApprovals > 0) coreStatus = 'pending_approval';
        }
      } catch {
        coreStatus = 'error';
      }

      inputs.push({
        id: 'core',
        label: coreLabel,
        subtitle: scopeLabel ?? '未选择作品 · 点击进入作品库',
        orbit: 0,
        kind: 'core',
        status: coreStatus,
        href: '#/projects',
        route: 'projects',
        notes: branchSnap
          ? `待审批 ${branchSnap.approvals} · 运行中 ${branchSnap.running} · 排队 ${branchSnap.queued}`
          : '选择作品后，三层轨道将自动映射人物、世界实体、故事线、章节、事件、伏笔与知识记录。',
      });

      if (active && projectId && branchId) {
        try {
          const [chars, worlds, arcs, rels, chapters, events, foreshadows, researchNotes] =
            await Promise.all([
              workspace('story.listKind', { projectId, branchId, kind: 'character', after: null }),
              workspace('story.listKind', {
                projectId,
                branchId,
                kind: 'world_entity',
                after: null,
              }),
              workspace('story.listKind', { projectId, branchId, kind: 'story_arc', after: null }),
              workspace('story.listKind', {
                projectId,
                branchId,
                kind: 'character_relationship',
                after: null,
              }),
              workspace('story.listKind', { projectId, branchId, kind: 'chapter', after: null }),
              workspace('story.listKind', {
                projectId,
                branchId,
                kind: 'narrative_event',
                after: null,
              }),
              workspace('story.listKind', {
                projectId,
                branchId,
                kind: 'foreshadowing',
                after: null,
              }),
              workspace('research.search', { projectId, branchId, query: '', after: null }),
            ]);

          const nodeIds = new Set<string>(['core']);
          const addStory = (
            rec: StoryDraftRevision,
            orbit: GraphOrbit,
            status: GraphNodeStatus = 'default',
          ) => {
            if (nodeIds.has(rec.id)) return;
            nodeIds.add(rec.id);
            inputs.push({
              id: rec.id,
              label: rec.title,
              subtitle: `${storyKindLabels[rec.kind]} · v${rec.version}`,
              orbit,
              kind:
                rec.kind === 'character_relationship' || rec.kind === 'story_fact'
                  ? 'story_arc'
                  : rec.kind,
              status,
              href: recordHref(storyRoute[rec.kind], {
                id: rec.id,
                version: rec.version,
                projectId,
                branchId,
              }),
              route: storyRoute[rec.kind],
              notes: rec.notes,
              version: rec.version,
            });
            graphLinks.push({
              id: `orbit:${rec.id}`,
              source: 'core',
              target: rec.id,
              kind: 'orbit',
            });
          };

          // Orbit 1: Characters, World Entities, Story Arcs
          chars.items.slice(0, 10).forEach((rec) => addStory(rec, 1));
          worlds.items.slice(0, 8).forEach((rec) => addStory(rec, 1));
          arcs.items.slice(0, 6).forEach((rec) => addStory(rec, 1));

          // Orbit 2: Chapters, Narrative Events
          chapters.items
            .slice(0, 12)
            .forEach((rec) =>
              addStory(rec, 2, branchSnap && branchSnap.running > 0 ? 'active_task' : 'default'),
            );
          events.items.slice(0, 10).forEach((rec) => addStory(rec, 2));

          // Orbit 3: Foreshadowing, Research / Knowledge
          foreshadows.items.slice(0, 10).forEach((rec) => addStory(rec, 3));
          for (const note of researchNotes.slice(0, 10)) {
            const id = `res:${note.id}`;
            if (nodeIds.has(id)) continue;
            nodeIds.add(id);
            const noteStatus: GraphNodeStatus =
              note.status === 'Contested'
                ? 'pending_approval'
                : note.status === 'Deprecated'
                  ? 'error'
                  : 'default';
            inputs.push({
              id,
              label: note.title,
              subtitle: `知识记录 · ${note.status} · v${note.version}`,
              orbit: 3,
              kind: 'research',
              status: noteStatus,
              href: recordHref('research', {
                id: note.id,
                version: note.version,
                projectId,
                branchId,
              }),
              route: 'research',
              notes: note.excerpt,
              version: note.version,
            });
            graphLinks.push({ id: `orbit:${id}`, source: 'core', target: id, kind: 'orbit' });
          }

          // Real semantic edges: Character relationships
          for (const rel of rels.items) {
            const pair = rel.references.characters ?? [];
            if (pair.length >= 2 && nodeIds.has(pair[0]!) && nodeIds.has(pair[1]!)) {
              graphLinks.push({
                id: `char-rel:${rel.id}`,
                source: pair[0]!,
                target: pair[1]!,
                kind: 'relation',
                label: rel.title || '人物关系',
              });
            }
          }

          // Real semantic edges: Story Arcs -> Characters
          for (const arc of arcs.items) {
            for (const cid of arc.references.characters ?? []) {
              if (nodeIds.has(arc.id) && nodeIds.has(cid)) {
                graphLinks.push({
                  id: `arc-char:${arc.id}:${cid}`,
                  source: arc.id,
                  target: cid,
                  kind: 'relation',
                  label: '故事线关联',
                });
              }
            }
          }

          // Real semantic edges: Chapters -> Arc / Viewpoint / Events
          for (const ch of chapters.items) {
            const refs: Array<[string[] | undefined, string]> = [
              [ch.references.arc, '所属故事线'],
              [ch.references.viewpoint, '视角人物'],
              [ch.references.events, '叙事事件'],
            ];
            for (const [ids, label] of refs) {
              for (const tid of ids ?? []) {
                if (nodeIds.has(ch.id) && nodeIds.has(tid)) {
                  graphLinks.push({
                    id: `ch-ref:${ch.id}:${tid}:${label}`,
                    source: ch.id,
                    target: tid,
                    kind: 'relation',
                    label,
                  });
                }
              }
            }
          }

          // Real semantic edges: Narrative Events -> Participants / Location / Chapter
          for (const ev of events.items) {
            const refs: Array<[string[] | undefined, string]> = [
              [ev.references.participants, '参与人物'],
              [ev.references.location, '发生地点'],
              [ev.references.chapter, '关联章节'],
            ];
            for (const [ids, label] of refs) {
              for (const tid of ids ?? []) {
                if (nodeIds.has(ev.id) && nodeIds.has(tid)) {
                  graphLinks.push({
                    id: `ev-ref:${ev.id}:${tid}:${label}`,
                    source: ev.id,
                    target: tid,
                    kind: 'relation',
                    label,
                  });
                }
              }
            }
          }

          // Real semantic edges: Foreshadowing -> Planted / Payoff chapters
          for (const fs of foreshadows.items) {
            for (const pid of fs.references.planted ?? []) {
              if (nodeIds.has(fs.id) && nodeIds.has(pid)) {
                graphLinks.push({
                  id: `fs-plant:${fs.id}:${pid}`,
                  source: fs.id,
                  target: pid,
                  kind: 'foreshadowing',
                  label: '伏笔埋设',
                });
              }
            }
            for (const pid of fs.references.payoff ?? []) {
              if (nodeIds.has(fs.id) && nodeIds.has(pid)) {
                graphLinks.push({
                  id: `fs-payoff:${fs.id}:${pid}`,
                  source: fs.id,
                  target: pid,
                  kind: 'foreshadowing',
                  label: '伏笔回收',
                });
              }
            }
          }
        } catch (cause) {
          if (mounted) setLoadError(String(cause));
        }
      }

      // If no project selected or empty branch, show orbital navigation entry nodes so the 3-orbit graph is immediately meaningful
      if (inputs.length === 1) {
        const entryNodes: ForceGraphNodeInput[] = [
          {
            id: 'nav:characters',
            label: '人物工作室',
            subtitle: '第一轨道 · 人物',
            orbit: 1,
            kind: 'character',
            status: 'default',
            href: '#/characters',
            route: 'characters',
          },
          {
            id: 'nav:world',
            label: '世界实体',
            subtitle: '第一轨道 · 世界观',
            orbit: 1,
            kind: 'world_entity',
            status: 'default',
            href: '#/world',
            route: 'world',
          },
          {
            id: 'nav:plot',
            label: '故事线',
            subtitle: '第一轨道 · 剧情',
            orbit: 1,
            kind: 'story_arc',
            status: 'default',
            href: '#/plot',
            route: 'plot',
          },
          {
            id: 'nav:writing',
            label: '写作工作台',
            subtitle: '第二轨道 · 章节',
            orbit: 2,
            kind: 'chapter',
            status: 'default',
            href: '#/writing',
            route: 'writing',
          },
          {
            id: 'nav:timeline',
            label: '时间线',
            subtitle: '第二轨道 · 叙事事件',
            orbit: 2,
            kind: 'narrative_event',
            status: 'default',
            href: '#/timeline',
            route: 'timeline',
          },
          {
            id: 'nav:approvals',
            label: '审批中心',
            subtitle: '治理与正史提交',
            orbit: 2,
            kind: 'route',
            status: branchSnap && branchSnap.approvals > 0 ? 'pending_approval' : 'default',
            href: '#/approvals',
            route: 'approvals',
          },
          {
            id: 'nav:research',
            label: '研究中心',
            subtitle: '第三轨道 · 知识记录',
            orbit: 3,
            kind: 'research',
            status: 'default',
            href: '#/research',
            route: 'research',
          },
          {
            id: 'nav:command',
            label: 'Command Center',
            subtitle: '运行与任务调度',
            orbit: 3,
            kind: 'route',
            status: branchSnap && branchSnap.running > 0 ? 'active_task' : 'default',
            href: '#/command',
            route: 'command',
          },
        ];
        for (const item of entryNodes) {
          inputs.push(item);
          graphLinks.push({
            id: `orbit:${item.id}`,
            source: 'core',
            target: item.id,
            kind: 'orbit',
          });
        }
      }

      if (!mounted) return;
      const initialized = initializeForceNodes(inputs, graphLinks);
      // Pre-settle a few frames for clean initial spring layout
      for (let i = 0; i < 45; i++) {
        stepForceSimulation(initialized, graphLinks, 0.9);
      }
      nodesRef.current = initialized;
      linksRef.current = graphLinks;
      setNodes([...initialized]);
      setLinks(graphLinks);
      setLoading(false);
      if (!reducedMotion) reheat(0.45);
    }

    void loadGraph();
    return () => {
      mounted = false;
    };
  }, [visible, active, projectId, branchId, projects, scopeLabel, reducedMotion]);

  // Wheel zoom on SVG
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !visible || layout !== 'space') return;
    function onWheel(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey || !event.deltaY) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      setCamera((c) => ({ ...c, zoom: Math.min(2.6, Math.max(0.45, c.zoom * factor)) }));
    }
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [layout, visible]);

  function clientToWorld(clientX: number, clientY: number) {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const cx = rect.width / 2 + camera.x;
    const cy = rect.height / 2 + camera.y;
    return {
      x: (clientX - rect.left - cx) / camera.zoom,
      y: (clientY - rect.top - cy) / camera.zoom,
    };
  }

  function onNodePointerDown(event: PointerEvent<SVGGElement>, node: ForceGraphNode) {
    event.stopPropagation();
    if (event.button !== 0) return;
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    dragNodeRef.current = {
      id: node.id,
      moved: false,
      startX: event.clientX,
      startY: event.clientY,
    };
    const target = nodesRef.current.find((n) => n.id === node.id);
    if (target) {
      target.fx = target.x;
      target.fy = target.y;
    }
    reheat(0.5);
  }

  function onNodePointerMove(event: PointerEvent<SVGGElement>, node: ForceGraphNode) {
    const drag = dragNodeRef.current;
    if (!drag || drag.id !== node.id) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 4) {
      drag.moved = true;
    }
    if (!drag.moved) return;
    const world = clientToWorld(event.clientX, event.clientY);
    const target = nodesRef.current.find((n) => n.id === node.id);
    if (target) {
      target.fx = world.x;
      target.fy = world.y;
      target.x = world.x;
      target.y = world.y;
    }
    reheat(0.35);
  }

  function onNodePointerUp(event: PointerEvent<SVGGElement>, node: ForceGraphNode) {
    const drag = dragNodeRef.current;
    if (!drag || drag.id !== node.id) return;
    const wasMoved = drag.moved;
    dragNodeRef.current = null;
    const target = nodesRef.current.find((n) => n.id === node.id);
    if (target) {
      if (target.orbit === 0) {
        target.fx = 0;
        target.fy = 0;
      } else {
        target.fx = null;
        target.fy = null;
      }
    }
    reheat(0.6);
    if (!wasMoved) {
      setSelectedId((prev) => (prev === node.id ? undefined : node.id));
    }
  }

  function onCanvasPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || dragNodeRef.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    panRef.current = { pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY };
    setPanning(true);
  }

  function onCanvasPointerMove(event: PointerEvent<SVGSVGElement>) {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    const dx = event.clientX - pan.lastX;
    const dy = event.clientY - pan.lastY;
    pan.lastX = event.clientX;
    pan.lastY = event.clientY;
    setCamera((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
  }

  function onCanvasPointerUp(event: PointerEvent<SVGSVGElement>) {
    if (panRef.current?.pointerId !== event.pointerId) return;
    panRef.current = null;
    setPanning(false);
  }

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      if (searchOpen) setSearchOpen(false);
      else if (selectedId) setSelectedId(undefined);
    } else if (event.key === '0' && !event.ctrlKey && !event.metaKey) {
      setCamera({ x: 0, y: 0, zoom: 1 });
    } else if ((event.key === '+' || event.key === '=') && !event.ctrlKey && !event.metaKey) {
      setCamera((c) => ({ ...c, zoom: Math.min(2.6, c.zoom * 1.15) }));
    } else if (event.key === '-' && !event.ctrlKey && !event.metaKey) {
      setCamera((c) => ({ ...c, zoom: Math.max(0.45, c.zoom / 1.15) }));
    }
  }

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const focusId = hoveredId ?? selectedId;
  const connectedSet = new Set<string>();
  if (focusId) {
    connectedSet.add(focusId);
    for (const l of links) {
      if (l.kind === 'orbit') continue;
      if (l.source === focusId) connectedSet.add(l.target);
      if (l.target === focusId) connectedSet.add(l.source);
    }
  }

  const selectedNode = selectedId ? nodeMap.get(selectedId) : undefined;
  const selectedLinks = selectedId
    ? links.filter(
        (l) => l.kind !== 'orbit' && (l.source === selectedId || l.target === selectedId),
      )
    : [];
  const relationCount = links.filter((l) => l.kind !== 'orbit').length;

  return (
    <div className="neural-home" hidden={!visible} onKeyDown={onKey}>
      {fallback.reason && !preferredLayout && (
        <p className="spatial-fallback-banner" role="status">
          {fallback.reason}
        </p>
      )}
      {loadError && <p role="alert">{loadError}</p>}

      {/* Floating Top Glass HUD */}
      <div className="neural-hud-top" aria-label="空间神经图控制栏">
        <div className="glass-pill">
          <label className="spatial-scope-select">
            <span className="sr-only">选择作品</span>
            <select
              value={projectId ?? ''}
              disabled={!active || busy || !projects.length}
              onChange={(event) => {
                const next = projects.find(({ id }) => id === event.currentTarget.value);
                if (next) onProject(next);
              }}
            >
              <option value="" disabled>
                选择作品
              </option>
              {projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                  {item.archived ? '（已归档）' : ''}
                </option>
              ))}
            </select>
          </label>
          {branches.length > 0 && (
            <label className="spatial-scope-select">
              <span className="sr-only">选择分支</span>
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

          <span className="glass-divider" aria-hidden="true" />

          <button
            type="button"
            className="glass-btn"
            aria-expanded={searchOpen}
            onClick={() => setSearchOpen((v) => !v)}
          >
            <SearchIcon size={13} />
            <span>检索</span>
          </button>

          <div className="spatial-segmented" role="group" aria-label="视图切换">
            <button
              type="button"
              aria-pressed={layout === 'space'}
              onClick={() => setPreferredLayout('space')}
            >
              神经图
            </button>
            <button
              type="button"
              aria-pressed={layout === 'list'}
              onClick={() => setPreferredLayout('list')}
            >
              2D 列表
            </button>
          </div>

          <a className="glass-btn is-accent" href="#/writing">
            写作台
          </a>
        </div>

        {searchOpen && (
          <div className="spatial-hud-search-pop">
            <SpatialSearch
              projectId={projectId}
              branchId={branchId}
              scopeLabel={scopeLabel}
              projects={projects}
              busy={busy}
              onProject={(item) => {
                onProject(item);
                setSearchOpen(false);
              }}
            />
          </div>
        )}
      </div>

      {active && projects.length === 0 && (
        <OnboardingGuide hasProject={false} projectSelected={false} />
      )}

      {/* Main Force-Directed Neural Graph OR 2D Equivalent List */}
      {layout === 'space' ? (
        <div className="neural-stage" aria-busy={loading}>
          <svg
            ref={svgRef}
            className={`neural-svg${panning ? ' is-panning' : ''}`}
            viewBox="-520 -430 1040 860"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label="NovelOS 三层轨道力导向神经图"
            onPointerDown={onCanvasPointerDown}
            onPointerMove={onCanvasPointerMove}
            onPointerUp={onCanvasPointerUp}
            onPointerCancel={onCanvasPointerUp}
          >
            <defs>
              <filter id="glow-cyan" x="-60%" y="-60%" width="220%" height="220%">
                <feGaussianBlur stdDeviation="7" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
              <filter id="glow-soft" x="-50%" y="-50%" width="200%" height="200%">
                <feGaussianBlur stdDeviation="3.5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            <g transform={`translate(${camera.x}, ${camera.y}) scale(${camera.zoom})`}>
              {/* Concentric Orbital Rings (Orbits 1, 2, 3) */}
              {([1, 2, 3] as const).map((orbit) => (
                <g key={orbit}>
                  <circle cx={0} cy={0} r={ORBIT_RADII[orbit]} className="neural-orbit-ring" />
                  <text
                    x={0}
                    y={-ORBIT_RADII[orbit] - 7}
                    textAnchor="middle"
                    className="neural-orbit-caption"
                  >
                    {ORBIT_META[orbit]}
                  </text>
                </g>
              ))}

              {/* Edges: Orbit Guides + Real Relationships + Foreshadowing Links */}
              {links.map((link) => {
                const a = nodeMap.get(link.source);
                const b = nodeMap.get(link.target);
                if (!a || !b) return null;
                const isDirect =
                  focusId !== undefined &&
                  link.kind !== 'orbit' &&
                  (link.source === focusId || link.target === focusId);
                const isDimmed =
                  focusId !== undefined &&
                  !isDirect &&
                  !(link.kind === 'orbit' && (link.source === focusId || link.target === focusId));
                return (
                  <line
                    key={link.id}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    className={`neural-link is-${link.kind}${isDirect ? ' is-highlighted' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                  />
                );
              })}

              {/* Circular Luminous Draggable Nodes */}
              {nodes.map((node) => {
                const isSelected = node.id === selectedId;
                const isDimmed = focusId !== undefined && !connectedSet.has(node.id);
                const fill = statusFill(node.status, node.orbit);
                const halo = statusHalo(node.status, isSelected);
                return (
                  <g
                    key={node.id}
                    transform={`translate(${node.x}, ${node.y})`}
                    className={`neural-node is-orbit-${node.orbit}${isSelected ? ' is-selected' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`${node.label}，${node.subtitle}，状态：${statusLabel(node.status)}`}
                    onPointerDown={(event) => onNodePointerDown(event, node)}
                    onPointerMove={(event) => onNodePointerMove(event, node)}
                    onPointerUp={(event) => onNodePointerUp(event, node)}
                    onDoubleClick={() => {
                      window.location.hash = node.href;
                    }}
                    onMouseEnter={() => setHoveredId(node.id)}
                    onMouseLeave={() =>
                      setHoveredId((prev) => (prev === node.id ? undefined : prev))
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setSelectedId(node.id);
                      }
                    }}
                  >
                    {/* Outer slow-breathing luminous halo */}
                    <circle
                      r={node.radius + (isSelected ? 11 : node.orbit === 0 ? 12 : 6)}
                      fill={halo}
                      fillOpacity={isSelected ? 0.28 : node.orbit === 0 ? 0.2 : 0.1}
                      className="neural-node-halo"
                      filter={
                        node.orbit === 0 || isSelected ? 'url(#glow-cyan)' : 'url(#glow-soft)'
                      }
                    />
                    {/* Frosted glass ring */}
                    <circle
                      r={node.radius + 2.5}
                      fill="rgba(255,255,255,0.06)"
                      stroke={isSelected ? '#22D3EE' : 'rgba(255,255,255,0.16)'}
                      strokeWidth={isSelected ? 1.8 : 1}
                    />
                    {/* Luminous core orb */}
                    <circle
                      r={node.radius}
                      fill={fill}
                      fillOpacity={
                        node.orbit === 0
                          ? 0.92
                          : node.orbit === 1
                            ? 0.85
                            : node.orbit === 2
                              ? 0.72
                              : 0.58
                      }
                      stroke={isSelected ? '#FFFFFF' : 'rgba(255,255,255,0.28)'}
                      strokeWidth={isSelected ? 1.5 : 0.8}
                      className="neural-node-body"
                      filter={node.orbit === 0 || isSelected ? 'url(#glow-cyan)' : undefined}
                    />
                    {/* Crisp label beneath orb */}
                    <text y={node.radius + 17} className="neural-node-label">
                      {node.label.length > 14 ? `${node.label.slice(0, 14)}…` : node.label}
                    </text>
                    {node.orbit <= 1 && (
                      <text y={node.radius + 30} className="neural-node-sub">
                        {node.subtitle}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          </svg>

          {/* Right Frosted-Glass Node Inspector */}
          {selectedNode && (
            <aside className="neural-inspector" aria-label="节点详情面板">
              <div className="neural-inspector-head">
                <div className="neural-inspector-title">
                  <span className="workbench-pill">
                    {ORBIT_META[selectedNode.orbit].split('·')[0]?.trim()} ·{' '}
                    {statusLabel(selectedNode.status)}
                  </span>
                  <h2>{selectedNode.label}</h2>
                  <span className="work-note">{selectedNode.subtitle}</span>
                </div>
                <button
                  type="button"
                  className="glass-btn"
                  onClick={() => setSelectedId(undefined)}
                >
                  Esc
                </button>
              </div>

              <a className="neural-inspector-cta" href={selectedNode.href}>
                <span>进入对应页面</span>
                <span aria-hidden="true">→</span>
              </a>

              {selectedNode.notes && (
                <div className="neural-inspector-section">
                  <h4>摘要</h4>
                  <p className="spatial-notes">
                    {selectedNode.notes.slice(0, 260)}
                    {selectedNode.notes.length > 260 ? '…' : ''}
                  </p>
                </div>
              )}

              <div className="neural-inspector-section">
                <h4>关联节点（{selectedLinks.length}）</h4>
                {selectedLinks.length === 0 ? (
                  <p className="work-note">当前节点暂无直接关系连线。</p>
                ) : (
                  <ul className="neural-inspector-links">
                    {selectedLinks.map((link) => {
                      const otherId = link.source === selectedNode.id ? link.target : link.source;
                      const other = nodeMap.get(otherId);
                      if (!other) return null;
                      return (
                        <li key={link.id}>
                          <button
                            type="button"
                            className="neural-inspector-link"
                            onClick={() => setSelectedId(other.id)}
                          >
                            <span>
                              {other.label} ·{' '}
                              <small className="work-note">{link.label ?? '关联'}</small>
                            </span>
                            <span aria-hidden="true">→</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </aside>
          )}

          {/* Floating Bottom-Left Status & Legend Pill */}
          <div className="neural-hud-bottom-left" aria-hidden="true">
            <div className="glass-pill">
              <span className="neural-stat-mono">
                {nodes.length} 节点 · {relationCount} 关联
              </span>
              <span className="glass-divider" />
              <span className="neural-legend-item">
                <span className="neural-legend-dot" style={{ background: '#22D3EE' }} />
                <span>活动/选中</span>
              </span>
              <span className="neural-legend-item">
                <span className="neural-legend-dot" style={{ background: '#FBBF24' }} />
                <span>待审批</span>
              </span>
              <span className="neural-legend-item">
                <span className="neural-legend-dot" style={{ background: '#F87171' }} />
                <span>出错</span>
              </span>
              <span className="neural-stat-mono">拖拽节点 · 滚轮缩放 · 双击进入</span>
            </div>
          </div>

          {/* Floating Bottom-Right Zoom Pill */}
          <div className="neural-hud-bottom-right" role="group" aria-label="画布缩放控制">
            <div className="glass-pill">
              <button
                type="button"
                className="glass-btn"
                aria-label="缩小"
                onClick={() => setCamera((c) => ({ ...c, zoom: Math.max(0.45, c.zoom / 1.15) }))}
              >
                −
              </button>
              <output className="neural-stat-mono" aria-live="off">
                {Math.round(camera.zoom * 100)}%
              </output>
              <button
                type="button"
                className="glass-btn"
                aria-label="放大"
                onClick={() => setCamera((c) => ({ ...c, zoom: Math.min(2.6, c.zoom * 1.15) }))}
              >
                +
              </button>
              <button
                type="button"
                className="glass-btn"
                onClick={() => setCamera({ x: 0, y: 0, zoom: 1 })}
              >
                居中
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* Accessible 2D Equivalent View (Grouped by the Exact 3 Orbits) */
        <div className="neural-list-view" aria-label="三层轨道 2D 等价列表">
          {([0, 1, 2, 3] as const).map((orbit) => {
            const group = nodes.filter((n) => n.orbit === orbit);
            if (!group.length) return null;
            return (
              <section key={orbit} className="neural-list-orbit">
                <h3>{ORBIT_META[orbit]}</h3>
                <div className="neural-list-grid">
                  {group.map((node) => (
                    <a key={node.id} className="neural-list-item" href={node.href}>
                      <span>
                        <strong>{node.label}</strong>
                        <small className="work-note" style={{ display: 'block' }}>
                          {node.subtitle}
                        </small>
                      </span>
                      <span
                        className="neural-legend-dot"
                        style={{ background: statusFill(node.status, node.orbit) }}
                        title={statusLabel(node.status)}
                      />
                    </a>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
