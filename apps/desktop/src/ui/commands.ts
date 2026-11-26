import { navigationGroups, navigationLabel, type WorkspacePage } from '../workspace-navigation.ts';
import { THEME_SKINS, type SkinId } from './theme.ts';

export type CommandKind = 'navigate' | 'action' | 'theme';

export type RegistryCommand = {
  id: string;
  kind: CommandKind;
  group: string;
  label: string;
  keywords?: readonly string[];
  shortcut?: string;
  route?: WorkspacePage;
  skinId?: SkinId;
};

/**
 * Windows Chinese IME conflict blacklist (per design spec §5.3).
 * Never assign these chords to application shortcuts.
 */
export const BLOCKED_SHORTCUT_CHORDS = new Set([
  'ctrl+space',
  'shift',
  'ctrl+.',
  'ctrl+shift+f',
  'alt+a',
]);

export function isBlockedShortcutChord(chord: string): boolean {
  const normalized = chord.trim().toLowerCase();
  if (BLOCKED_SHORTCUT_CHORDS.has(normalized)) return true;
  if (normalized.startsWith('ctrl+alt+')) return true;
  return false;
}

export type KeyEventLike = {
  key: string;
  code?: string;
  keyCode?: number;
  isComposing?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  target?: EventTarget | null;
};

/**
 * Returns true while an IME composition session is active (Windows Microsoft Pinyin / Sogou).
 */
export function isImeComposing(event: KeyEventLike): boolean {
  return event.isComposing === true || event.keyCode === 229 || event.key === 'Process';
}

export function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * G + <letter> chord mapping for rapid workspace switching (non-editable focus only).
 */
export const GO_SHORTCUTS: Record<string, WorkspacePage> = {
  o: 'overview',
  w: 'writing',
  p: 'projects',
  s: 'studio',
  c: 'characters',
  d: 'world',
  k: 'plot',
  t: 'timeline',
  r: 'research',
  a: 'approvals',
  v: 'advisor',
  m: 'command',
  e: 'outcomes',
};

export const SHORTCUT_GROUPS: readonly {
  title: string;
  items: readonly { keys: string; description: string }[];
}[] = [
  {
    title: 'Cockpit 驾驶舱',
    items: [
      { keys: 'Ctrl + K', description: '打开全局命令面板（> 动作 · @ 页面）' },
      { keys: 'Shift + Tab', description: '在 规划(Plan) / 写作(Write) / 审校(Review) 间切换' },
      { keys: 'Ctrl + Shift + L', description: '打开 / 收起 SideChat 私密旁路抽屉' },
      { keys: 'Alt + R', description: '打开 RewindOverlay 时间旅行检查点浮层' },
      { keys: '?', description: '打开 / 关闭快捷键速查表' },
    ],
  },
  {
    title: '快速跨页与测绘',
    items: [
      { keys: 'G → O / W / A', description: '跳转到空间总览 / 写作工作台 / 审批中心' },
      { keys: 'G → P / C / D / M', description: '跳转到作品库 / 人物 / 世界观 / Command Center' },
      { keys: 'L', description: '在空间测绘图谱与 2D 列表之间无损切换' },
      { keys: 'Ctrl + S / F11', description: '保存章节正文 / 切换写作专注模式' },
      { keys: 'Ctrl + J / Ctrl + Enter', description: '呼出内联 AI 补丁 / 将补丁并入草稿' },
      { keys: '/ 与 @', description: '在写作编辑器插入场景节拍块或引用设定实体' },
    ],
  },
  {
    title: '审批中心',
    items: [
      { keys: 'J / K', description: '在提案队列中向下 / 向上切换' },
      { keys: 'A', description: '批准当前审查中的提案（Approved，不写入正史）' },
      { keys: 'Shift + A', description: '对已批准提案执行正式提交（Apply）' },
      { keys: 'R / D', description: '拒绝 / 暂缓当前审查中的提案' },
    ],
  },
];

export function buildBaseCommands(currentPage: WorkspacePage): RegistryCommand[] {
  const navCommands: RegistryCommand[] = navigationGroups.flatMap((group) =>
    group.items.map((route) => {
      const goEntry = Object.entries(GO_SHORTCUTS).find(([, target]) => target === route);
      return {
        id: `nav:${route}`,
        kind: 'navigate',
        group: group.label,
        label: navigationLabel(route),
        route,
        shortcut: goEntry ? `G ${goEntry[0].toUpperCase()}` : undefined,
        keywords: [route, group.label, route === currentPage ? '当前' : ''],
      };
    }),
  );

  const skinCommands: RegistryCommand[] = THEME_SKINS.map((skin) => ({
    id: `skin:${skin.id}`,
    kind: 'theme',
    group: 'Theme Studio',
    label: `切换皮肤：${skin.name}（${skin.subtitle.split('·')[0]?.trim()}）`,
    skinId: skin.id,
    keywords: ['theme', 'skin', '主题', '皮肤', skin.id, skin.name, skin.scheme],
  }));

  const actionCommands: RegistryCommand[] = [
    {
      id: 'action:sidechat',
      kind: 'action',
      group: 'Cockpit',
      label: '打开 / 收起 SideChat 私密旁路抽屉',
      shortcut: 'Ctrl+Shift+L',
      keywords: ['sidechat', 'advisor', '旁路', '私密顾问'],
    },
    {
      id: 'action:rewind',
      kind: 'action',
      group: 'Cockpit',
      label: '打开 Rewind 时间旅行检查点浮层',
      shortcut: 'Alt+R',
      keywords: ['rewind', 'history', '时间旅行', '检查点', '回滚'],
    },
    {
      id: 'action:cycle-mode',
      kind: 'action',
      group: 'Cockpit',
      label: '切换创作模式（Plan / Write / Review）',
      shortcut: 'Shift+Tab',
      keywords: ['mode', 'plan', 'write', 'review', '模式'],
    },
    {
      id: 'action:shortcuts',
      kind: 'action',
      group: '帮助',
      label: '查看键盘快捷键速查表',
      shortcut: '?',
      keywords: ['keyboard', 'shortcuts', 'help', '快捷键'],
    },
    {
      id: 'action:toggle-sidebar',
      kind: 'action',
      group: '界面',
      label: '展开 / 收起左侧导航栏',
      keywords: ['sidebar', 'nav', '侧栏', '折叠'],
    },
  ];

  return [...actionCommands, ...skinCommands, ...navCommands];
}

export function filterRegistryCommands(
  commands: readonly RegistryCommand[],
  rawQuery: string,
): RegistryCommand[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [...commands];

  let mode: 'all' | 'action' | 'navigate' = 'all';
  let term = trimmed;
  if (trimmed.startsWith('>')) {
    mode = 'action';
    term = trimmed.slice(1).trim();
  } else if (trimmed.startsWith('@')) {
    mode = 'navigate';
    term = trimmed.slice(1).trim();
  }

  const scoped =
    mode === 'action'
      ? commands.filter((cmd) => cmd.kind !== 'navigate')
      : mode === 'navigate'
        ? commands.filter((cmd) => cmd.kind === 'navigate')
        : commands;

  if (!term) return [...scoped];
  const lower = term.toLocaleLowerCase();
  return scoped.filter(
    (cmd) =>
      cmd.label.toLocaleLowerCase().includes(lower) ||
      cmd.group.toLocaleLowerCase().includes(lower) ||
      (cmd.route && cmd.route.toLocaleLowerCase().includes(lower)) ||
      (cmd.keywords?.some((kw) => kw.toLocaleLowerCase().includes(lower)) ?? false),
  );
}
