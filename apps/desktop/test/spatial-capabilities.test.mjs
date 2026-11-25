import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectSpatialFallback, SPATIAL_VIEWPOINTS } from '../src/spatial-capabilities.ts';

test('detectSpatialFallback defaults to space on capable desktop and falls back to 2D list otherwise', () => {
  assert.deepEqual(
    detectSpatialFallback({
      compact: false,
      reducedMotion: false,
      lowPerformance: false,
      webglAvailable: true,
    }),
    { defaultLayout: 'space', reason: null },
  );
  const noWebgl = detectSpatialFallback({
    compact: false,
    reducedMotion: false,
    lowPerformance: false,
    webglAvailable: false,
  });
  assert.equal(noWebgl.defaultLayout, 'list');
  assert.match(noWebgl.reason ?? '', /WebGL/);

  const reduced = detectSpatialFallback({
    compact: false,
    reducedMotion: true,
    lowPerformance: false,
    webglAvailable: true,
  });
  assert.equal(reduced.defaultLayout, 'list');
  assert.match(reduced.reason ?? '', /减少动态效果/);

  const lowPerf = detectSpatialFallback({
    compact: false,
    reducedMotion: false,
    lowPerformance: true,
    webglAvailable: true,
  });
  assert.equal(lowPerf.defaultLayout, 'list');

  const compact = detectSpatialFallback({
    compact: true,
    reducedMotion: false,
    lowPerformance: false,
    webglAvailable: true,
  });
  assert.equal(compact.defaultLayout, 'list');
});

test('SPATIAL_VIEWPOINTS covers overview plus all 5 domains with unique shortcuts', () => {
  assert.deepEqual(
    SPATIAL_VIEWPOINTS.map((v) => v.id),
    ['overview', 'works', 'knowledge', 'creation', 'intelligence', 'experience'],
  );
  const shortcuts = new Set(SPATIAL_VIEWPOINTS.map((v) => v.shortcut));
  assert.equal(shortcuts.size, SPATIAL_VIEWPOINTS.length);
});
