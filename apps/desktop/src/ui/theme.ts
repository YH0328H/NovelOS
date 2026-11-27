export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type ProseThemePreference = 'inherit' | 'light' | 'dark';

export type SkinId = 'origami-metal' | 'neon-flow' | 'editorial-cinema';

export type SkinDefinition = {
  id: SkinId;
  name: string;
  subtitle: string;
  tags: readonly string[];
  scheme: ResolvedTheme;
  swatches: {
    canvas: string;
    panel: string;
    accent: string;
    ink: string;
  };
};

export const THEME_SKINS: readonly SkinDefinition[] = [
  {
    id: 'origami-metal',
    name: '折光 · 结构感',
    subtitle: '折纸工业美学 · 折叠金属切面高光与硬朗几何秩序',
    tags: ['折纸工业美学', '强结构节奏'],
    scheme: 'light',
    swatches: {
      canvas: '#E7EAEE',
      panel: '#F5F7FA',
      accent: '#1E40AF',
      ink: '#10141C',
    },
  },
  {
    id: 'neon-flow',
    name: '流光 · 未来感',
    subtitle: '60FPS 满帧动效 · 3D 霓虹流光与深空科技 HUD 界面',
    tags: ['60FPS满帧动效', '3D霓虹流光'],
    scheme: 'dark',
    swatches: {
      canvas: '#060812',
      panel: '#0D1224',
      accent: '#22D3EE',
      ink: '#ECF6FF',
    },
  },
  {
    id: 'editorial-cinema',
    name: '细腻 · 电影感',
    subtitle: '人文杂志排版 · 暖纸胶片色调与克制电影叙事节奏',
    tags: ['人文杂志排版', '克制电影叙事'],
    scheme: 'light',
    swatches: {
      canvas: '#F2EBE0',
      panel: '#FAF5EC',
      accent: '#9A4A2E',
      ink: '#221C16',
    },
  },
] as const;

export type CockpitMode = 'plan' | 'write' | 'review';

export const COCKPIT_MODES: readonly {
  id: CockpitMode;
  label: string;
  short: string;
  description: string;
  defaultRoute: 'overview' | 'writing' | 'approvals';
}[] = [
  {
    id: 'plan',
    label: '规划 Plan',
    short: 'PLAN',
    description: '总览测绘、大纲架构、人物与世界观设定',
    defaultRoute: 'overview',
  },
  {
    id: 'write',
    label: '写作 Write',
    short: 'WRITE',
    description: '沉浸长文写作、章节起草与上下文检索',
    defaultRoute: 'writing',
  },
  {
    id: 'review',
    label: '审校 Review',
    short: 'REVIEW',
    description: '正史审批、字词级 Diff 与运行监控',
    defaultRoute: 'approvals',
  },
] as const;

export function nextCockpitMode(current: CockpitMode): CockpitMode {
  if (current === 'plan') return 'write';
  if (current === 'write') return 'review';
  return 'plan';
}

const COLOR_SCHEME_KEY = 'novelos-color-scheme';
const PROSE_THEME_KEY = 'novelos-prose-theme';
const SKIN_KEY = 'novelos-skin';

export function isSkinId(value: string | null): value is SkinId {
  return THEME_SKINS.some((skin) => skin.id === value);
}

export function getSkinDefinition(id: SkinId): SkinDefinition {
  return THEME_SKINS.find((skin) => skin.id === id) ?? THEME_SKINS[0]!;
}

export function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'dark';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

const LEGACY_SKIN_MAP: Record<string, SkinId> = {
  obsidian: 'neon-flow',
  nordic: 'neon-flow',
  swiss: 'origami-metal',
  ivory: 'editorial-cinema',
  amber: 'editorial-cinema',
};

export function readStoredSkin(): SkinId {
  try {
    const stored = window.localStorage.getItem(SKIN_KEY);
    if (isSkinId(stored)) return stored;
    if (stored && stored in LEGACY_SKIN_MAP) return LEGACY_SKIN_MAP[stored]!;
  } catch {
    // Ignore storage access errors.
  }
  return getSystemTheme() === 'light' ? 'editorial-cinema' : 'neon-flow';
}

export function applySkin(skinId: SkinId): void {
  const def = getSkinDefinition(skinId);
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-skin', def.id);
  }
  applyThemeMeta(def.scheme);
}

export function setSkinPreference(skinId: SkinId): void {
  const def = getSkinDefinition(skinId);
  try {
    window.localStorage.setItem(SKIN_KEY, def.id);
    window.localStorage.setItem(COLOR_SCHEME_KEY, def.scheme);
  } catch {
    // Apply visually even when persistence is unavailable.
  }
  applySkin(def.id);
}

export function cycleSkin(current: SkinId): SkinId {
  const idx = THEME_SKINS.findIndex((item) => item.id === current);
  const next = THEME_SKINS[(idx + 1) % THEME_SKINS.length]!;
  return next.id;
}

export function readStoredTheme(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(COLOR_SCHEME_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // Storage unavailable; treat as following system.
  }
  return 'system';
}

export function resolveTheme(pref: ThemePreference, systemTheme = getSystemTheme()): ResolvedTheme {
  return pref === 'system' ? systemTheme : pref;
}

export function applyThemeMeta(pref: ThemePreference): void {
  if (typeof document === 'undefined') return;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'color-scheme';
    document.head.appendChild(meta);
  }
  meta.content = pref === 'system' ? 'light dark' : pref;
}

export function setThemePreference(pref: ThemePreference): void {
  try {
    if (pref === 'system') {
      window.localStorage.removeItem(COLOR_SCHEME_KEY);
      window.localStorage.removeItem(SKIN_KEY);
      if (typeof document !== 'undefined') {
        document.documentElement.removeAttribute('data-skin');
      }
    } else {
      window.localStorage.setItem(COLOR_SCHEME_KEY, pref);
      const mappedSkin: SkinId = pref === 'light' ? 'editorial-cinema' : 'neon-flow';
      window.localStorage.setItem(SKIN_KEY, mappedSkin);
      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-skin', mappedSkin);
      }
    }
  } catch {
    // Apply visually even when persistence is unavailable.
  }
  applyThemeMeta(pref);
}

export function computeNextQuickTheme(
  currentPref: ThemePreference,
  systemTheme = getSystemTheme(),
): ThemePreference {
  const rendered = resolveTheme(currentPref, systemTheme);
  const target: ResolvedTheme = rendered === 'dark' ? 'light' : 'dark';
  return target === systemTheme ? 'system' : target;
}

export function readProseTheme(): ProseThemePreference {
  try {
    const stored = window.localStorage.getItem(PROSE_THEME_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // Ignore storage errors.
  }
  return 'inherit';
}

export function setProseTheme(pref: ProseThemePreference): void {
  try {
    if (pref === 'inherit') {
      window.localStorage.removeItem(PROSE_THEME_KEY);
    } else {
      window.localStorage.setItem(PROSE_THEME_KEY, pref);
    }
  } catch {
    // Apply visually even when persistence is unavailable.
  }
  if (typeof document !== 'undefined') {
    if (pref === 'inherit') {
      document.documentElement.removeAttribute('data-theme-prose');
    } else {
      document.documentElement.setAttribute('data-theme-prose', pref);
    }
  }
}

export function subscribeThemeStorage(onChange: (skin: SkinId) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: StorageEvent) => {
    if (event.key !== SKIN_KEY && event.key !== COLOR_SCHEME_KEY && event.key !== null) return;
    const next = readStoredSkin();
    applySkin(next);
    onChange(next);
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}
