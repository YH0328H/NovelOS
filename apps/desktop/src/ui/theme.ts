export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type ProseThemePreference = 'inherit' | 'light' | 'dark';

export type SkinId = 'obsidian' | 'ivory' | 'swiss' | 'nordic' | 'amber';

export type SkinDefinition = {
  id: SkinId;
  name: string;
  subtitle: string;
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
    id: 'obsidian',
    name: 'Obsidian Studio',
    subtitle: '深石墨精工 · 高反差暗色驾驶舱',
    scheme: 'dark',
    swatches: {
      canvas: '#0C0D10',
      panel: '#13151A',
      accent: '#60A5FA',
      ink: '#F3F4F6',
    },
  },
  {
    id: 'ivory',
    name: 'Ivory Paper',
    subtitle: '温润宣纸 · 文学书房日间首选',
    scheme: 'light',
    swatches: {
      canvas: '#F3EFE6',
      panel: '#FAF8F3',
      accent: '#2B5B84',
      ink: '#1F1E1A',
    },
  },
  {
    id: 'swiss',
    name: 'Swiss Light',
    subtitle: '极简瑞士白 · 极致锐利清爽',
    scheme: 'light',
    swatches: {
      canvas: '#F5F6F8',
      panel: '#FFFFFF',
      accent: '#2563EB',
      ink: '#111215',
    },
  },
  {
    id: 'nordic',
    name: 'Nordic Slate',
    subtitle: '北欧石板蓝 · 冷静深邃长篇测绘',
    scheme: 'dark',
    swatches: {
      canvas: '#0F141C',
      panel: '#151C26',
      accent: '#38BDF8',
      ink: '#E8EEF5',
    },
  },
  {
    id: 'amber',
    name: 'Amber Ink',
    subtitle: '暗夜暖墨 · 低蓝光长时间写作护眼',
    scheme: 'dark',
    swatches: {
      canvas: '#14120F',
      panel: '#1C1915',
      accent: '#E2A856',
      ink: '#EAE2D0',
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

export function readStoredSkin(): SkinId {
  try {
    const stored = window.localStorage.getItem(SKIN_KEY);
    if (isSkinId(stored)) return stored;
  } catch {
    // Ignore storage access errors.
  }
  return getSystemTheme() === 'light' ? 'ivory' : 'obsidian';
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
      const mappedSkin: SkinId = pref === 'light' ? 'ivory' : 'obsidian';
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
