import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type {
  Branch,
  CommandBranchOverview,
  Project,
  StoryDraftRevision,
} from '../../../packages/shared-types/desktop-workspace';
import {
  clusterOverflowNodes,
  collectNeighborhood,
  initializeForceNodes,
  ORBIT_RADII,
  selectIssueNodeIds,
  stepForceSimulation,
  type ForceGraphLink,
  type ForceGraphNode,
  type ForceGraphNodeInput,
  type GraphNodeStatus,
  type GraphOrbit,
} from './force-graph';
import { isEditableTarget, isImeComposing } from './ui/commands';
import {
  Clock,
  List,
  MessageSquareLock,
  Minus,
  Network,
  PenTool,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  X,
} from './ui/icons';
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
  telemetry?: CommandBranchOverview;
  busy: boolean;
  onProject: (item: Project) => void;
  onBranch: (item: Branch) => void;
  onOpenRewind?: () => void;
  onOpenSideChat?: () => void;
};

type OrbitCounts = Record<GraphOrbit, { shown: number; total: number }>;

const compactQuery = '(max-width: 899px), (max-height: 619px)';

function statusTone(status: GraphNodeStatus, orbit: GraphOrbit): string {
  if (status === 'pending_approval') return 'var(--status-pending)';
  if (status === 'active_task') return 'var(--accent)';
  if (status === 'error') return 'var(--status-error)';
  if (orbit === 0) return 'var(--ink-primary)';
  if (orbit === 1) return 'var(--ink-primary)';
  if (orbit === 2) return 'var(--ink-secondary)';
  return 'var(--ink-muted)';
}

function statusGlyph(status: GraphNodeStatus, orbit: GraphOrbit): string {
  if (status === 'pending_approval') return '◆';
  if (status === 'error') return '▲';
  if (status === 'active_task') return '●';
  if (orbit === 0) return '▣';
  return '○';
}

function statusLabel(status: GraphNodeStatus): string {
  if (status === 'pending_approval') return '待审批';
  if (status === 'active_task') return '进行中';
  if (status === 'error') return '冲突/出错';
  return '正常';
}

const ORBIT_META: Record<GraphOrbit, string> = {
  0: 'ORBIT 00 · 当前作品中枢',
  1: 'ORBIT 01 · 人物 / 世界实体 / 故事线',
  2: 'ORBIT 02 · 章节 / 叙事事件',
  3: 'ORBIT 03 · 伏笔 / 知识记录',
};

const EMPTY_COUNTS: OrbitCounts = {
  0: { shown: 0, total: 0 },
  1: { shown: 0, total: 0 },
  2: { shown: 0, total: 0 },
  3: { shown: 0, total: 0 },
};

function renderNodeGeometry(node: ForceGraphNode, isSelected: boolean) {
  const stroke = isSelected ? 'var(--accent)' : statusTone(node.status, node.orbit);
  const fill =
    node.orbit === 0
      ? 'var(--action-primary-bg)'
      : node.status === 'pending_approval'
        ? 'var(--status-pending-soft)'
        : node.status === 'error'
          ? 'var(--status-error-soft)'
          : node.status === 'active_task'
            ? 'var(--accent-soft)'
            : 'var(--surface-panel)';
  const r = node.radius;

  if (node.status === 'pending_approval') {
    const d = r + 1.5;
    return (
      <polygon
        points={`0,${-d} ${d},0 0,${d} ${-d},0`}
        fill={fill}
        stroke={stroke}
        strokeWidth={isSelected ? 2 : 1.5}
      />
    );
  }
  if (node.status === 'error') {
    const d = r + 1.5;
    return (
      <polygon
        points={`0,${-d} ${d * 0.95},${d * 0.85} ${-d * 0.95},${d * 0.85}`}
        fill={fill}
        stroke={stroke}
        strokeWidth={isSelected ? 2 : 1.5}
      />
    );
  }
  if (node.orbit === 0) {
    const size = r * 1.45;
    return (
      <rect
        x={-size / 2}
        y={-size / 2}
        width={size}
        height={size}
        rx={7}
        fill={fill}
        stroke={isSelected ? 'var(--accent)' : 'var(--border-strong)'}
        strokeWidth={isSelected ? 2 : 1.25}
      />
    );
  }
  return (
    <>
      {node.status === 'active_task' && (
        <circle
          r={r + 4.5}
          fill="none"
          stroke="var(--accent)"
          strokeWidth={1}
          strokeDasharray="3 3"
        />
      )}
      <circle
        r={r}
        fill={fill}
        stroke={stroke}
        strokeWidth={isSelected ? 2 : 1.4}
        strokeDasharray={node.kind === 'foreshadowing' ? '3 2' : undefined}
      />
      {node.kind === 'foreshadowing' && (
        <text
          y={3.5}
          textAnchor="middle"
          fontSize={10}
          fill="var(--ink-secondary)"
          pointerEvents="none"
        >
          ?
        </text>
      )}
    </>
  );
}

export function SpatialHome({
  visible,
  active,
  scopeLabel,
  projects,
  branchId,
  projectId,
  telemetry,
  busy,
  onProject,
  onOpenRewind,
  onOpenSideChat,
}: Props) {
  const [preferredLayout, setPreferredLayout] = useState<'space' | 'list'>();
  const [viewMode, setViewMode] = useState<'all' | 'issues'>('all');
  const [hopDepth, setHopDepth] = useState<1 | 2 | 3>(1);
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
  const [orbitTotals, setOrbitTotals] = useState<OrbitCounts>(EMPTY_COUNTS);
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

  // Global 'L' hotkey when SpatialHome is visible (lossless Space <-> 2D List toggle)
  useEffect(() => {
    if (!visible) return;
    const onGlobalKey = (event: globalThis.KeyboardEvent) => {
      if (
        isImeComposing(event) ||
        isEditableTarget(event.target) ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) {
        return;
      }
      if (event.key.toLowerCase() === 'l') {
        event.preventDefault();
        setPreferredLayout((prev) => {
          const current = prev ?? fallback.defaultLayout;
          return current === 'space' ? 'list' : 'space';
        });
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, [visible, fallback.defaultLayout]);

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

  // Build real 3-orbit survey graph from backend snapshot
  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    setSelectedId(undefined);
    setHoveredId(undefined);
    setLoadError('');

    const currentProject = projects.find((item) => item.id === projectId);
    const coreLabel = currentProject ? currentProject.name : '未选择作品';

    async function loadGraph() {
      setLoading(true);
      const inputs: ForceGraphNodeInput[] = [];
      const graphLinks: ForceGraphLink[] = [];
      const totals: OrbitCounts = {
        0: { shown: 1, total: 1 },
        1: { shown: 0, total: 0 },
        2: { shown: 0, total: 0 },
        3: { shown: 0, total: 0 },
      };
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
        subtitle: scopeLabel ?? '选择或创建作品开始测绘',
        orbit: 0,
        kind: 'core',
        status: coreStatus,
        href: '#/projects',
        route: 'projects',
        notes: branchSnap
          ? `待审批 ${branchSnap.approvals} · 运行中 ${branchSnap.running} · 排队 ${branchSnap.queued}`
          : '选择作品后，三层同心标尺将映射当前分支的人物、世界实体、故事线、章节、事件、伏笔与知识记录。',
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

          totals[1].total = chars.items.length + worlds.items.length + arcs.items.length;
          totals[2].total = chapters.items.length + events.items.length;
          totals[3].total = foreshadows.items.length + researchNotes.length;

          const nodeIds = new Set<string>(['core']);
          const addStory = (
            rec: StoryDraftRevision,
            orbit: GraphOrbit,
            status: GraphNodeStatus = 'default',
          ) => {
            if (nodeIds.has(rec.id)) return;
            nodeIds.add(rec.id);
            totals[orbit].shown += 1;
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

          // Budgeted per-orbit projection (max 120 screen budget)
          chars.items.slice(0, 16).forEach((rec) => addStory(rec, 1));
          worlds.items.slice(0, 12).forEach((rec) => addStory(rec, 1));
          arcs.items.slice(0, 8).forEach((rec) => addStory(rec, 1));

          chapters.items
            .slice(0, 20)
            .forEach((rec) =>
              addStory(rec, 2, branchSnap && branchSnap.running > 0 ? 'active_task' : 'default'),
            );
          events.items.slice(0, 14).forEach((rec) => addStory(rec, 2));

          foreshadows.items.slice(0, 14).forEach((rec) => addStory(rec, 3));
          for (const note of researchNotes.slice(0, 14)) {
            const id = `res:${note.id}`;
            if (nodeIds.has(id)) continue;
            nodeIds.add(id);
            totals[3].shown += 1;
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

          // Real semantic edges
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

      // Navigation entry nodes when no project/records exist yet (explicitly labeled as navigation entries)
      if (inputs.length === 1) {
        const entryNodes: ForceGraphNodeInput[] = [
          {
            id: 'nav:characters',
            label: '人物工作室',
            subtitle: '入口 · 第一轨道',
            orbit: 1,
            kind: 'character',
            status: 'default',
            href: '#/characters',
            route: 'characters',
          },
          {
            id: 'nav:world',
            label: '世界观',
            subtitle: '入口 · 第一轨道',
            orbit: 1,
            kind: 'world_entity',
            status: 'default',
            href: '#/world',
            route: 'world',
          },
          {
            id: 'nav:plot',
            label: '剧情与故事线',
            subtitle: '入口 · 第一轨道',
            orbit: 1,
            kind: 'story_arc',
            status: 'default',
            href: '#/plot',
            route: 'plot',
          },
          {
            id: 'nav:writing',
            label: '写作工作台',
            subtitle: '入口 · 第二轨道',
            orbit: 2,
            kind: 'chapter',
            status: 'default',
            href: '#/writing',
            route: 'writing',
          },
          {
            id: 'nav:timeline',
            label: '时间线',
            subtitle: '入口 · 第二轨道',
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
            subtitle: '入口 · 第三轨道',
            orbit: 3,
            kind: 'research',
            status: 'default',
            href: '#/research',
            route: 'research',
          },
          {
            id: 'nav:command',
            label: 'Command Center',
            subtitle: '运行与预算',
            orbit: 3,
            kind: 'route',
            status: branchSnap && branchSnap.running > 0 ? 'active_task' : 'default',
            href: '#/command',
            route: 'command',
          },
        ];
        for (const item of entryNodes) {
          totals[item.orbit].shown += 1;
          totals[item.orbit].total += 1;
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
      const clustered = clusterOverflowNodes(inputs, graphLinks, 120);
      const initialized = initializeForceNodes(clustered.nodes, clustered.links);
      for (let i = 0; i < 45; i++) {
        stepForceSimulation(initialized, clustered.links, 0.9);
      }
      nodesRef.current = initialized;
      linksRef.current = clustered.links;
      setNodes([...initialized]);
      setLinks(clustered.links);
      setOrbitTotals(totals);
      setLoading(false);
      if (!reducedMotion) reheat(0.4);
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
      if (!event.deltaY) return;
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
    if (isImeComposing(event) || isEditableTarget(event.target)) return;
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

  const issueNodeIds = useMemo(() => selectIssueNodeIds(nodes, links), [nodes, links]);
  const visibleNodes = useMemo(
    () => (viewMode === 'issues' ? nodes.filter((n) => issueNodeIds.has(n.id)) : nodes),
    [nodes, viewMode, issueNodeIds],
  );
  const visibleNodeMap = useMemo(() => new Map(visibleNodes.map((n) => [n.id, n])), [visibleNodes]);
  const visibleLinks = useMemo(
    () => links.filter((l) => visibleNodeMap.has(l.source) && visibleNodeMap.has(l.target)),
    [links, visibleNodeMap],
  );

  const focusId = hoveredId ?? selectedId;
  const connectedSet = useMemo(() => {
    if (!focusId) return new Set<string>();
    return collectNeighborhood(focusId, visibleLinks, hopDepth);
  }, [focusId, visibleLinks, hopDepth]);

  const selectedNode = selectedId ? visibleNodeMap.get(selectedId) : undefined;
  const selectedLinks = selectedId
    ? visibleLinks.filter(
        (l) => l.kind !== 'orbit' && (l.source === selectedId || l.target === selectedId),
      )
    : [];
  const relationCount = visibleLinks.filter((l) => l.kind !== 'orbit').length;

  return (
    <div className="neural-home" hidden={!visible} onKeyDown={onKey}>
      {fallback.reason && !preferredLayout && (
        <p className="spatial-fallback-banner" role="status">
          {fallback.reason}
        </p>
      )}
      {loadError && <p role="alert">{loadError}</p>}

      {/* Cockpit Hero Strip: Current Focus + Direct Actions */}
      <section className="cockpit-hero-strip" aria-label="创作驾驶舱快速入口">
        <div className="cockpit-hero-title">
          <span className="cockpit-hero-kicker">COCKPIT SURVEY</span>
          <h2>{scopeLabel ?? '欢迎进入 NovelOS 创作驾驶舱'}</h2>
          <p className="work-note" style={{ margin: 0 }}>
            {telemetry
              ? `运行中 ${telemetry.running + telemetry.queued} · 待审批 ${telemetry.approvals} · 需关注 ${telemetry.attention}`
              : '在左上角切换作品与分支，或点击右侧按钮直接进入写作与时间旅行'}
          </p>
        </div>
        <div className="cockpit-hero-actions">
          <a className="swiss-btn is-primary" href="#/writing">
            <PenTool size={14} strokeWidth={1.6} aria-hidden="true" />
            <span>进入写作台</span>
          </a>
          <a className="swiss-btn" href="#/approvals">
            <ShieldCheck size={14} strokeWidth={1.6} aria-hidden="true" />
            <span>
              审批队列{telemetry && telemetry.approvals > 0 ? ` (${telemetry.approvals})` : ''}
            </span>
          </a>
          {onOpenRewind && (
            <button type="button" className="swiss-btn" onClick={onOpenRewind}>
              <Clock size={14} strokeWidth={1.6} aria-hidden="true" />
              <span>Rewind</span>
            </button>
          )}
          {onOpenSideChat && (
            <button type="button" className="swiss-btn" onClick={onOpenSideChat}>
              <MessageSquareLock size={14} strokeWidth={1.6} aria-hidden="true" />
              <span>私密顾问</span>
            </button>
          )}
        </div>
      </section>

      {/* Precision Map Controls Bar */}
      <div className="spatial-toolbar" aria-label="空间测绘控制栏">
        <div className="spatial-toolbar-group">
          <div className="spatial-segmented" role="group" aria-label="信息过滤视图">
            <button
              type="button"
              aria-pressed={viewMode === 'all'}
              onClick={() => setViewMode('all')}
            >
              全景
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'issues'}
              onClick={() => setViewMode('issues')}
              title="聚焦待审批、冲突、进行中与伏笔及其关联节点"
            >
              问题聚焦
            </button>
          </div>

          <div className="spatial-segmented" role="group" aria-label="关联跳数">
            {([1, 2, 3] as const).map((h) => (
              <button
                key={h}
                type="button"
                aria-pressed={hopDepth === h}
                onClick={() => setHopDepth(h)}
                title={`聚焦节点时高亮 ${h} 跳关系`}
              >
                {h}-hop
              </button>
            ))}
          </div>
        </div>

        <div className="spatial-toolbar-group">
          <button type="button" aria-expanded={searchOpen} onClick={() => setSearchOpen((v) => !v)}>
            <Search size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>检索</span>
          </button>

          <div className="spatial-segmented" role="group" aria-label="视图切换 (L)">
            <button
              type="button"
              aria-pressed={layout === 'space'}
              onClick={() => setPreferredLayout('space')}
            >
              <Network size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>测绘图</span>
            </button>
            <button
              type="button"
              aria-pressed={layout === 'list'}
              onClick={() => setPreferredLayout('list')}
            >
              <List size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>2D 列表</span>
            </button>
          </div>
        </div>
      </div>

      {searchOpen && (
        <div className="spatial-search-drawer">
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

      {active && projects.length === 0 && (
        <OnboardingGuide hasProject={false} projectSelected={false} />
      )}

      {/* Main Precision Survey Graph OR 2D Equivalent List (Shared Selection & Filter State) */}
      {layout === 'space' ? (
        <div className="neural-stage" aria-busy={loading}>
          <svg
            ref={svgRef}
            className={`neural-svg${panning ? ' is-panning' : ''}`}
            viewBox="-520 -430 1040 860"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label="NovelOS 三层同心轨道叙事测绘图"
            onPointerDown={onCanvasPointerDown}
            onPointerMove={onCanvasPointerMove}
            onPointerUp={onCanvasPointerUp}
            onPointerCancel={onCanvasPointerUp}
          >
            <g transform={`translate(${camera.x}, ${camera.y}) scale(${camera.zoom})`}>
              {/* Precision Axis Crosshair */}
              <line
                x1={-410}
                y1={0}
                x2={410}
                y2={0}
                stroke="var(--border-subtle)"
                strokeWidth={0.75}
              />
              <line
                x1={0}
                y1={-410}
                x2={0}
                y2={410}
                stroke="var(--border-subtle)"
                strokeWidth={0.75}
              />

              {/* Concentric Orbital Rings with M/N Shown Counters */}
              {([1, 2, 3] as const).map((orbit) => {
                const shown = visibleNodes.filter((n) => n.orbit === orbit).length;
                const total = orbitTotals[orbit].total;
                return (
                  <g key={orbit}>
                    <circle cx={0} cy={0} r={ORBIT_RADII[orbit]} className="neural-orbit-ring" />
                    <text
                      x={0}
                      y={-ORBIT_RADII[orbit] - 7}
                      textAnchor="middle"
                      className="neural-orbit-caption"
                    >
                      {`${ORBIT_META[orbit]}  [${shown}/${total}]`}
                    </text>
                  </g>
                );
              })}

              {/* Edges */}
              {visibleLinks.map((link) => {
                const a = visibleNodeMap.get(link.source);
                const b = visibleNodeMap.get(link.target);
                if (!a || !b) return null;
                const isHighlighted =
                  focusId !== undefined &&
                  link.kind !== 'orbit' &&
                  connectedSet.has(link.source) &&
                  connectedSet.has(link.target);
                const isDimmed = focusId !== undefined && !isHighlighted;
                return (
                  <line
                    key={link.id}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    className={`neural-link is-${link.kind}${isHighlighted ? ' is-highlighted' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                  />
                );
              })}

              {/* Triple-Encoded Precision Nodes (Color + Shape + Label) */}
              {visibleNodes.map((node) => {
                const isSelected = node.id === selectedId;
                const isDimmed = focusId !== undefined && !connectedSet.has(node.id);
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
                    {renderNodeGeometry(node, isSelected)}
                    {node.orbit === 0 && (
                      <text
                        y={4}
                        textAnchor="middle"
                        fontSize={10}
                        fontWeight={600}
                        fill="var(--action-primary-fg)"
                        pointerEvents="none"
                      >
                        CORE
                      </text>
                    )}
                    <text y={node.radius + 16} className="neural-node-label">
                      {node.label.length > 14 ? `${node.label.slice(0, 14)}…` : node.label}
                    </text>
                    {node.orbit <= 1 && (
                      <text y={node.radius + 29} className="neural-node-sub">
                        {node.subtitle}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          </svg>

          {/* Right Swiss Node Inspector */}
          {selectedNode && (
            <aside className="neural-inspector" aria-label="节点详情面板">
              <div className="neural-inspector-head">
                <div>
                  <span className="workbench-pill">
                    {statusGlyph(selectedNode.status, selectedNode.orbit)}{' '}
                    {statusLabel(selectedNode.status)}
                  </span>
                  <h2>{selectedNode.label}</h2>
                  <span className="work-note">{selectedNode.subtitle}</span>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="关闭节点详情"
                  onClick={() => setSelectedId(undefined)}
                >
                  <X size={15} strokeWidth={1.6} aria-hidden="true" />
                </button>
              </div>

              <a className="neural-inspector-cta" href={selectedNode.href}>
                <span>打开对应工作区</span>
                <span aria-hidden="true">→</span>
              </a>

              {selectedNode.notes && (
                <div className="neural-inspector-section">
                  <h4>摘要</h4>
                  <p className="work-note" style={{ color: 'var(--ink-body)', margin: 0 }}>
                    {selectedNode.notes.slice(0, 260)}
                    {selectedNode.notes.length > 260 ? '…' : ''}
                  </p>
                </div>
              )}

              <div className="neural-inspector-section">
                <h4>直接关联（{selectedLinks.length}）</h4>
                {selectedLinks.length === 0 ? (
                  <p className="work-note">当前节点暂无直接关系连线。</p>
                ) : (
                  <ul className="neural-inspector-links">
                    {selectedLinks.map((link) => {
                      const otherId = link.source === selectedNode.id ? link.target : link.source;
                      const other = visibleNodeMap.get(otherId);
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
        </div>
      ) : (
        /* Accessible 2D Equivalent View (Shares Selection, Filter Mode & Orbit Counters) */
        <div className="neural-list-view" aria-label="三层轨道 2D 等价列表">
          {([0, 1, 2, 3] as const).map((orbit) => {
            const group = visibleNodes.filter((n) => n.orbit === orbit);
            if (!group.length) return null;
            return (
              <section key={orbit} className="neural-list-orbit">
                <div className="neural-list-orbit-head">
                  <h3>{ORBIT_META[orbit]}</h3>
                  <span className="neural-stat-mono">
                    已展示 {group.length} / {orbitTotals[orbit].total}
                  </span>
                </div>
                <div className="neural-list-grid">
                  {group.map((node) => (
                    <a
                      key={node.id}
                      className={`neural-list-item${selectedId === node.id ? ' is-selected' : ''}`}
                      href={node.href}
                      onFocus={() => setSelectedId(node.id)}
                    >
                      <span>
                        <strong style={{ display: 'block', fontSize: 13.5 }}>{node.label}</strong>
                        <small className="work-note">{node.subtitle}</small>
                      </span>
                      <span
                        className="workbench-pill"
                        style={{ color: statusTone(node.status, node.orbit) }}
                      >
                        {statusGlyph(node.status, node.orbit)} {statusLabel(node.status)}
                      </span>
                    </a>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Precision Footer Telemetry & Zoom Bar */}
      <footer className="neural-footer-bar">
        <div className="neural-legend-row">
          <span className="neural-stat-mono">
            {visibleNodes.length} 节点 · {relationCount} 关联
          </span>
          <span className="spatial-divider" aria-hidden="true" />
          <span className="neural-legend-item" style={{ color: 'var(--accent)' }}>
            ● 进行中
          </span>
          <span className="neural-legend-item" style={{ color: 'var(--status-pending)' }}>
            ◆ 待审批
          </span>
          <span className="neural-legend-item" style={{ color: 'var(--status-error)' }}>
            ▲ 冲突
          </span>
          <span className="neural-legend-item">○ 正常</span>
          <span className="neural-stat-mono">L 切换 2D · 双击进入</span>
        </div>

        {layout === 'space' && (
          <div className="spatial-toolbar-group" role="group" aria-label="画布缩放控制">
            <button
              type="button"
              className="icon-btn"
              aria-label="缩小"
              onClick={() => setCamera((c) => ({ ...c, zoom: Math.max(0.45, c.zoom / 1.15) }))}
            >
              <Minus size={13} strokeWidth={1.6} aria-hidden="true" />
            </button>
            <output className="neural-stat-mono" aria-live="off">
              {Math.round(camera.zoom * 100)}%
            </output>
            <button
              type="button"
              className="icon-btn"
              aria-label="放大"
              onClick={() => setCamera((c) => ({ ...c, zoom: Math.min(2.6, c.zoom * 1.15) }))}
            >
              <Plus size={13} strokeWidth={1.6} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="重置视图"
              title="居中重置 (0)"
              onClick={() => setCamera({ x: 0, y: 0, zoom: 1 })}
            >
              <RotateCcw size={13} strokeWidth={1.6} aria-hidden="true" />
            </button>
          </div>
        )}
      </footer>
    </div>
  );
}
