export type SpatialDomainId = 'works' | 'knowledge' | 'creation' | 'intelligence' | 'experience';
export type SpatialViewpointId = 'overview' | SpatialDomainId;

export type SpatialViewpoint = {
  id: SpatialViewpointId;
  label: string;
  shortcut: string;
  camera: { x: number; y: number; zoom: number };
};

export const SPATIAL_VIEWPOINTS: readonly SpatialViewpoint[] = [
  { id: 'overview', label: '全景视角', shortcut: '0', camera: { x: 0, y: 0, zoom: 1 } },
  { id: 'works', label: '作品视角', shortcut: '1', camera: { x: 110, y: 70, zoom: 1.25 } },
  { id: 'knowledge', label: '知识视角', shortcut: '2', camera: { x: 120, y: -70, zoom: 1.25 } },
  { id: 'creation', label: '创作视角', shortcut: '3', camera: { x: -10, y: 120, zoom: 1.25 } },
  { id: 'intelligence', label: '智能视角', shortcut: '4', camera: { x: -110, y: 65, zoom: 1.25 } },
  { id: 'experience', label: '经验视角', shortcut: '5', camera: { x: -110, y: -75, zoom: 1.25 } },
];

export type FallbackEnvironment = {
  compact: boolean;
  reducedMotion: boolean;
  lowPerformance: boolean;
  webglAvailable: boolean;
};

export type SpatialFallbackDecision = {
  defaultLayout: 'space' | 'list';
  reason: string | null;
};

export function detectSpatialFallback(env: FallbackEnvironment): SpatialFallbackDecision {
  if (!env.webglAvailable) {
    return {
      defaultLayout: 'list',
      reason: '未检测到可用 WebGL 环境，已自动平滑回退至 2D 等价列表视图。',
    };
  }
  if (env.reducedMotion) {
    return {
      defaultLayout: 'list',
      reason: '已尊重系统「减少动态效果」偏好，默认使用 2D 等价列表视图。',
    };
  }
  if (env.lowPerformance) {
    return {
      defaultLayout: 'list',
      reason: '检测到低性能设备配置，已自动切换至轻量 2D 等价列表视图。',
    };
  }
  if (env.compact) {
    return { defaultLayout: 'list', reason: '当前窗口尺寸较紧凑，已自动使用 2D 等价列表视图。' };
  }
  return { defaultLayout: 'space', reason: null };
}

export function probeWebGLAvailable(): boolean {
  if (typeof document === 'undefined') return true;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}
