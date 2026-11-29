import type { StoryKind } from '../../../packages/shared-types/desktop-workspace';

export const navigation = [
  ['overview', '总导演对话'],
  ['projects', '作品库'],
  ['studio', '创作工作室'],
  ['writing', '写作工作台'],
  ['world', '故事与世界观'],
  ['characters', '人物工作室'],
  ['plot', '剧情工作室'],
  ['timeline', '时间线'],
  ['research', '研究中心'],
  ['memory', '记忆中心'],
  ['advisor', '创作顾问'],
  ['agents', 'Agent 中心'],
  ['extensions', '扩展中心'],
  ['style', '风格档案'],
  ['outcomes', '成果与导出'],
  ['approvals', '审批中心'],
  ['command', 'Command Center'],
  ['backups', '备份与恢复'],
  ['settings', '设置'],
] as const;

export type WorkspacePage = (typeof navigation)[number][0];

export type NavigationGroup = {
  id: 'overview' | 'writing' | 'worldbuilding' | 'governance' | 'system';
  label: string;
  collapsible?: boolean;
  items: readonly WorkspacePage[];
};

export const navigationGroups: readonly NavigationGroup[] = [
  {
    id: 'overview',
    label: '总览',
    items: ['overview', 'projects'],
  },
  {
    id: 'writing',
    label: '写作',
    items: ['writing', 'studio', 'plot', 'timeline', 'outcomes'],
  },
  {
    id: 'worldbuilding',
    label: '设定',
    items: ['characters', 'world', 'research', 'memory'],
  },
  {
    id: 'governance',
    label: '审批与 AI',
    items: ['approvals', 'advisor', 'command', 'agents'],
  },
  {
    id: 'system',
    label: '更多',
    collapsible: true,
    items: ['style', 'extensions', 'backups', 'settings'],
  },
] as const;

export function navigationLabel(page: WorkspacePage): string {
  return navigation.find(([id]) => id === page)?.[1] ?? page;
}

export const primaryNavHubs: readonly {
  route: WorkspacePage;
  label: string;
  children: readonly WorkspacePage[];
}[] = [
  { route: 'overview', label: '总导演对话', children: ['projects', 'agents'] },
  { route: 'writing', label: '写作台', children: ['outcomes', 'studio'] },
  { route: 'timeline', label: '故事与泳道', children: ['plot', 'characters', 'world', 'research'] },
  {
    route: 'memory',
    label: '记忆与工具',
    children: ['extensions', 'approvals', 'command', 'advisor'],
  },
  { route: 'settings', label: '设置', children: ['style', 'backups'] },
];

export function navigationGroupFor(page: WorkspacePage): NavigationGroup {
  return navigationGroups.find((group) => group.items.includes(page)) ?? navigationGroups[0];
}

export const storyKindLabels: Record<StoryKind, string> = {
  character: '人物',
  character_relationship: '人物关系',
  world_entity: '世界实体',
  story_arc: '故事线',
  chapter: '章节',
  narrative_event: '时间线事件',
  story_fact: '事实',
  foreshadowing: '伏笔',
};

export const storyRoute: Record<StoryKind, WorkspacePage> = {
  chapter: 'writing',
  character: 'characters',
  character_relationship: 'characters',
  world_entity: 'world',
  narrative_event: 'timeline',
  story_arc: 'plot',
  story_fact: 'plot',
  foreshadowing: 'plot',
};

export type RecordTarget = { id: string; version: number; projectId?: string; branchId?: string };

export function recordHref(page: WorkspacePage, target: Required<RecordTarget>) {
  const query = new URLSearchParams({ ...target, version: String(target.version) });
  return `#/${page}?${query}`;
}

export function currentRoute(hash: string) {
  const path = hash.split('?', 1)[0];
  return navigation.find(([id]) => path === `#/${id}`) ?? navigation[0];
}

export function storyTarget(hash: string): RecordTarget | undefined {
  const index = hash.indexOf('?');
  if (index < 0) return undefined;
  const params = new URLSearchParams(hash.slice(index + 1));
  const id = params.get('id');
  const version = Number(params.get('version'));
  if (
    !id ||
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ||
    !Number.isSafeInteger(version) ||
    version < 1
  )
    return undefined;
  const projectId = params.get('projectId');
  const branchId = params.get('branchId');
  if (projectId === null && branchId === null) return { id, version };
  const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  if (!projectId || !branchId || !uuid.test(projectId) || !uuid.test(branchId)) return undefined;
  return { id, version, projectId, branchId };
}

export function approvalTarget(hash: string) {
  const [path, query] = hash.split('?');
  if (path !== '#/approvals' || !query) return undefined;
  const id = new URLSearchParams(query).get('proposal');
  return id && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ? id : undefined;
}

export function workflowTarget(hash: string) {
  const [path, query] = hash.split('?');
  if (!query || (path !== '#/command' && path !== '#/writing' && path !== '#/agents'))
    return undefined;
  const id = new URLSearchParams(query).get('workflow');
  return id && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ? id : undefined;
}

export const linkedTab = {
  studio: 'blueprints',
  writing: 'story',
  world: 'story',
  characters: 'story',
  plot: 'story',
  timeline: 'story',
  research: 'research',
  memory: 'memory',
  advisor: 'advisor',
  agents: 'agents',
  extensions: 'extensions',
  style: 'style',
  outcomes: 'outcomes',
  approvals: 'approvals',
  command: 'command',
  backups: 'backups',
  settings: 'settings',
} as const;
