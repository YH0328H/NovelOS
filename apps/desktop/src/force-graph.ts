import type { WorkspacePage } from './workspace-navigation';

export type GraphOrbit = 0 | 1 | 2 | 3;

export type GraphNodeStatus = 'default' | 'pending_approval' | 'active_task' | 'error';

export type GraphNodeKind =
  | 'core'
  | 'character'
  | 'world_entity'
  | 'story_arc'
  | 'chapter'
  | 'narrative_event'
  | 'foreshadowing'
  | 'research'
  | 'route';

export type ForceGraphNodeInput = {
  id: string;
  label: string;
  subtitle: string;
  orbit: GraphOrbit;
  kind: GraphNodeKind;
  status: GraphNodeStatus;
  href: string;
  route: WorkspacePage;
  notes?: string;
  version?: number;
};

export type ForceGraphNode = ForceGraphNodeInput & {
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx: number | null;
  fy: number | null;
  radius: number;
  degree: number;
};

export type ForceGraphLink = {
  id: string;
  source: string;
  target: string;
  kind: 'orbit' | 'relation' | 'foreshadowing';
  label?: string;
};

export const ORBIT_RADII: Record<GraphOrbit, number> = {
  0: 0,
  1: 158,
  2: 268,
  3: 372,
};

export function baseRadiusForOrbit(
  orbit: GraphOrbit,
  degree: number,
  status: GraphNodeStatus,
): number {
  const base = orbit === 0 ? 30 : orbit === 1 ? 14 : orbit === 2 ? 10.5 : 8;
  const degreeBonus = orbit === 0 ? 0 : Math.min(4.5, degree * 0.85);
  const statusBonus = status === 'default' ? 0 : 1.5;
  return Number((base + degreeBonus + statusBonus).toFixed(2));
}

export function initializeForceNodes(
  inputs: readonly ForceGraphNodeInput[],
  links: readonly ForceGraphLink[],
): ForceGraphNode[] {
  const degreeMap = new Map<string, number>();
  for (const link of links) {
    if (link.kind === 'orbit') continue;
    degreeMap.set(link.source, (degreeMap.get(link.source) ?? 0) + 1);
    degreeMap.set(link.target, (degreeMap.get(link.target) ?? 0) + 1);
  }

  const byOrbit = new Map<GraphOrbit, ForceGraphNodeInput[]>([
    [0, []],
    [1, []],
    [2, []],
    [3, []],
  ]);
  for (const item of inputs) {
    byOrbit.get(item.orbit)?.push(item);
  }

  const nodes: ForceGraphNode[] = [];
  for (const orbit of [0, 1, 2, 3] as const) {
    const group = byOrbit.get(orbit) ?? [];
    const r = ORBIT_RADII[orbit];
    const phase = orbit === 1 ? -Math.PI / 2 : orbit === 2 ? -Math.PI / 3 : -Math.PI / 5;
    group.forEach((item, idx) => {
      const angle = group.length > 0 ? phase + (idx / group.length) * Math.PI * 2 : 0;
      const degree = degreeMap.get(item.id) ?? 0;
      nodes.push({
        ...item,
        x: orbit === 0 ? 0 : Math.cos(angle) * r,
        y: orbit === 0 ? 0 : Math.sin(angle) * r,
        vx: 0,
        vy: 0,
        fx: orbit === 0 ? 0 : null,
        fy: orbit === 0 ? 0 : null,
        radius: baseRadiusForOrbit(orbit, degree, item.status),
        degree,
      });
    });
  }
  return nodes;
}

/**
 * Advances one frame of radial-orbit spring physics.
 * Returns total kinetic energy so callers can stop requestAnimationFrame when settled.
 */
export function stepForceSimulation(
  nodes: ForceGraphNode[],
  links: readonly ForceGraphLink[],
  alpha = 1,
): number {
  const index = new Map<string, ForceGraphNode>();
  for (const n of nodes) index.set(n.id, n);

  const kRadial = 0.085 * alpha;
  const kRepel = 1450 * alpha;
  const kLink = 0.032 * alpha;
  const damping = 0.82;

  // 1. Concentric orbital spring attraction
  for (const n of nodes) {
    if (n.fx !== null && n.fy !== null) continue;
    const targetR = ORBIT_RADII[n.orbit];
    const dist = Math.hypot(n.x, n.y) || 0.001;
    const diff = targetR - dist;
    n.vx += (n.x / dist) * diff * kRadial;
    n.vy += (n.y / dist) * diff * kRadial;
  }

  // 2. Pairwise repulsion & collision spacing
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i]!;
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j]!;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let distSq = dx * dx + dy * dy;
      if (distSq < 1) {
        dx = 0.7;
        dy = 0.7;
        distSq = 1;
      }
      const dist = Math.sqrt(distSq);
      const minSpacing = a.radius + b.radius + 46;
      let force = kRepel / Math.max(distSq, 900);
      if (dist < minSpacing) {
        force += ((minSpacing - dist) / minSpacing) * 2.2 * alpha;
      }
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      if (a.fx === null) a.vx -= fx;
      if (a.fy === null) a.vy -= fy;
      if (b.fx === null) b.vx += fx;
      if (b.fy === null) b.vy += fy;
    }
  }

  // 3. Semantic relationship spring links (pull related nodes naturally closer)
  for (const link of links) {
    if (link.kind === 'orbit') continue;
    const a = index.get(link.source);
    const b = index.get(link.target);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 0.001;
    const desired = link.kind === 'foreshadowing' ? 140 : 120;
    const pull = (dist - desired) * kLink;
    const fx = (dx / dist) * pull;
    const fy = (dy / dist) * pull;
    if (a.fx === null) a.vx += fx;
    if (a.fy === null) a.vy += fy;
    if (b.fx === null) b.vx -= fx;
    if (b.fy === null) b.vy -= fy;
  }

  // 4. Velocity integration & damping
  let energy = 0;
  for (const n of nodes) {
    if (n.fx !== null && n.fy !== null) {
      n.x = n.fx;
      n.y = n.fy;
      n.vx = 0;
      n.vy = 0;
      continue;
    }
    n.vx *= damping;
    n.vy *= damping;
    n.x += n.vx;
    n.y += n.vy;
    energy += Math.abs(n.vx) + Math.abs(n.vy);
  }
  return energy;
}
