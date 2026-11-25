import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  baseRadiusForOrbit,
  initializeForceNodes,
  ORBIT_RADII,
  stepForceSimulation,
} from '../src/force-graph.ts';

test('force graph places center at origin and outer orbits in descending size order', () => {
  const nodes = initializeForceNodes(
    [
      {
        id: 'core',
        label: '时锁城',
        subtitle: '当前作品',
        orbit: 0,
        kind: 'core',
        status: 'default',
        href: '#/projects',
        route: 'projects',
      },
      {
        id: 'c1',
        label: '林暮声',
        subtitle: '人物',
        orbit: 1,
        kind: 'character',
        status: 'default',
        href: '#/characters',
        route: 'characters',
      },
      {
        id: 'ch1',
        label: '第 1 章',
        subtitle: '章节',
        orbit: 2,
        kind: 'chapter',
        status: 'active_task',
        href: '#/writing',
        route: 'writing',
      },
      {
        id: 'f1',
        label: '银色胎记',
        subtitle: '伏笔',
        orbit: 3,
        kind: 'foreshadowing',
        status: 'pending_approval',
        href: '#/plot',
        route: 'plot',
      },
    ],
    [{ id: 'l1', source: 'c1', target: 'ch1', kind: 'relation', label: '视角人物' }],
  );

  const core = nodes.find((n) => n.id === 'core');
  assert.ok(core);
  assert.equal(core.x, 0);
  assert.equal(core.y, 0);
  assert.ok(baseRadiusForOrbit(0, 0, 'default') > baseRadiusForOrbit(1, 0, 'default'));
  assert.ok(baseRadiusForOrbit(1, 0, 'default') > baseRadiusForOrbit(2, 0, 'default'));
  assert.ok(baseRadiusForOrbit(2, 0, 'default') > baseRadiusForOrbit(3, 0, 'default'));
});

test('spring physics settles to rest and keeps nodes near their target orbits', () => {
  const links = [{ id: 'l1', source: 'c1', target: 'c2', kind: 'relation', label: '人物关系' }];
  const nodes = initializeForceNodes(
    [
      {
        id: 'core',
        label: '时锁城',
        subtitle: '当前作品',
        orbit: 0,
        kind: 'core',
        status: 'default',
        href: '#/projects',
        route: 'projects',
      },
      {
        id: 'c1',
        label: '林暮声',
        subtitle: '人物',
        orbit: 1,
        kind: 'character',
        status: 'default',
        href: '#/characters',
        route: 'characters',
      },
      {
        id: 'c2',
        label: '苏未央',
        subtitle: '人物',
        orbit: 1,
        kind: 'character',
        status: 'default',
        href: '#/characters',
        route: 'characters',
      },
    ],
    links,
  );

  nodes[1].x = 320;
  nodes[1].y = 20;
  let energy = 100;
  for (let i = 0; i < 180; i++) {
    energy = stepForceSimulation(nodes, links, 1);
  }
  assert.ok(energy < 0.25, `expected settled energy < 0.25, got ${energy}`);
  const r1 = Math.hypot(nodes[1].x, nodes[1].y);
  assert.ok(
    Math.abs(r1 - ORBIT_RADII[1]) < 45,
    `expected c1 near orbit 1 (${ORBIT_RADII[1]}), got ${r1}`,
  );
});
