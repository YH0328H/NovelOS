import type { ChapterContext } from '../../../../packages/shared-types/desktop-workspace';

export type ContextEntityCard = {
  id: string;
  name: string;
  kindLabel: string;
  layer: 'L1' | 'L2' | 'L3' | 'L4';
  authority: string;
  version: number;
  summary: string;
};

export type SlashBeatCommand = {
  id: string;
  label: string;
  hint: string;
  keywords: readonly string[];
  template: string;
};

export const SLASH_SCENE_BEATS: readonly SlashBeatCommand[] = [
  {
    id: 'scene-break',
    label: '场景分隔符',
    hint: '插入标准场景切换线 ***',
    keywords: ['scene', 'break', 'sep', '场景', '分隔'],
    template: '\n***\n\n',
  },
  {
    id: 'scene-header',
    label: '场景时空标头',
    hint: '时间 · 地点 · 视角人物',
    keywords: ['header', 'time', 'place', '时空', '地点', '视角'],
    template: '【场景 · 时间 / 地点 / 视角】\n',
  },
  {
    id: 'conflict-beat',
    label: '冲突转折节拍',
    hint: '记录本场核心冲突与目标阻力',
    keywords: ['conflict', 'turn', '冲突', '转折', '节拍'],
    template: '【节拍 · 核心冲突：目标 / 阻力 / 代价】\n',
  },
  {
    id: 'foreshadow-beat',
    label: '伏笔埋设 / 回收标记',
    hint: '标注待埋设或待回收的叙事线索',
    keywords: ['foreshadow', 'clue', '伏笔', '线索', '回收'],
    template: '【伏笔 · 线索内容（待回收）】\n',
  },
  {
    id: 'dialogue-beat',
    label: '双人对话起手',
    hint: '快速插入标准中文引号对白框架',
    keywords: ['dialogue', 'talk', '对话', '台词'],
    template: '「」\n「」',
  },
  {
    id: 'author-note',
    label: '作者草稿批注',
    hint: '仅保留在草稿中的修订备忘',
    keywords: ['note', 'todo', '批注', '备忘'],
    template: '（作者批注：）',
  },
] as const;

export const INLINE_AI_PRESETS = [
  {
    id: 'continue',
    label: '顺势续写',
    instruction:
      '承接当前结尾情绪与节奏，自然续写下一段推进情节（约 300-500 字），严守已确认正史与视角边界。',
  },
  {
    id: 'polish',
    label: '润色文字',
    instruction: '保持原意与事件顺序不变，优化句子节奏、动作细节与画面感，去除重复词和冗余修饰。',
  },
  {
    id: 'expand',
    label: '扩写细节',
    instruction:
      '在当前选中片段或结尾处补足感官细节、心理潜台词与环境氛围，不擅自新增未授权正史设定。',
  },
  {
    id: 'tighten',
    label: '精简提速',
    instruction: '压缩拖沓说明，强化动作与对话推进力，保留全部关键事实与伏笔线索。',
  },
] as const;

const REASON_LABELS: Record<string, string> = {
  project_core: '核心正史',
  entity_canon: '正史实体',
  target_chapter: '当前章节档案',
  chapter_arc: '所属故事线',
  arc_character: '故事线人物',
  viewpoint_character: '视角人物',
  chapter_event: '关联事件',
  chapter_fact: '关联事实',
  related_research: '已核验研究',
  branch_memory: '受保护记忆',
};

/**
 * Extracts deduplicated named entities from the real CIE compiled context
 * for non-intrusive @ autocomplete and hover reference cards (never fabricates entities).
 */
export function extractContextEntities(context?: ChapterContext): ContextEntityCard[] {
  if (!context) return [];
  const byName = new Map<string, ContextEntityCard>();

  for (const comp of context.components) {
    let name = '';
    let summary = '';
    if (comp.reason === 'entity_canon') {
      name = comp.content.title.trim();
      summary = comp.content.text.trim();
    } else if (comp.reason === 'related_research') {
      name = comp.content.title.trim();
      summary = `${comp.content.citation ? `[${comp.content.citation}] ` : ''}${comp.content.excerpt.trim()}`;
    } else if (
      comp.reason === 'arc_character' ||
      comp.reason === 'viewpoint_character' ||
      comp.reason === 'chapter_arc' ||
      comp.reason === 'chapter_event' ||
      comp.reason === 'chapter_fact'
    ) {
      name = comp.content.title.trim();
      summary = comp.content.notes.trim();
    }

    if (!name || name.length < 2) continue;
    const existing = byName.get(name);
    // Prefer L1 applied canon over draft entries when names collide
    if (existing && existing.layer === 'L1' && comp.layer !== 'L1') continue;

    byName.set(name, {
      id: `${comp.source_id}:v${comp.source_version}`,
      name,
      kindLabel: REASON_LABELS[comp.reason] ?? comp.reason,
      layer: comp.layer,
      authority: comp.authority,
      version: comp.source_version,
      summary: summary || '（暂无摘要）',
    });
  }

  return [...byName.values()].sort((a, b) => b.name.length - a.name.length);
}

export type TextMatchRange = {
  from: number;
  to: number;
  entity: ContextEntityCard;
};

/**
 * Finds non-overlapping occurrences of known context entities within a visible text slice.
 */
export function findEntityMatches(
  text: string,
  entities: readonly ContextEntityCard[],
  baseOffset = 0,
): TextMatchRange[] {
  if (!text || entities.length === 0) return [];
  const matches: TextMatchRange[] = [];
  const occupied: Array<[number, number]> = [];

  for (const entity of entities) {
    let start = 0;
    while (start < text.length) {
      const idx = text.indexOf(entity.name, start);
      if (idx < 0) break;
      const end = idx + entity.name.length;
      const overlaps = occupied.some(([a, b]) => idx < b && end > a);
      if (!overlaps) {
        occupied.push([idx, end]);
        matches.push({ from: baseOffset + idx, to: baseOffset + end, entity });
      }
      start = end;
    }
  }

  return matches.sort((a, b) => a.from - b.from);
}

export type ActiveTrigger =
  | { kind: 'slash'; from: number; to: number; query: string }
  | { kind: 'mention'; from: number; to: number; query: string }
  | null;

/**
 * Detects an active `/` scene-beat trigger (at line start or after whitespace)
 * or `@` entity mention trigger immediately preceding the cursor.
 */
export function detectEditorTrigger(docText: string, cursorPos: number): ActiveTrigger {
  const safePos = Math.max(0, Math.min(cursorPos, docText.length));
  const lineStart = docText.lastIndexOf('\n', safePos - 1) + 1;
  const beforeCursor = docText.slice(lineStart, safePos);

  // Slash command at start of line (ignoring leading spaces/fullwidth spaces)
  const slashMatch = beforeCursor.match(/^[\s\u3000]*(\/([^\s/]{0,20}))$/);
  if (slashMatch) {
    const token = slashMatch[1]!;
    return {
      kind: 'slash',
      from: safePos - token.length,
      to: safePos,
      query: slashMatch[2] ?? '',
    };
  }

  // @ entity mention anywhere in line without spaces
  const mentionMatch = beforeCursor.match(
    /(?:^|[\s\u3000，。！？：「」『』（）()])(@([^\s@]{0,24}))$/,
  );
  if (mentionMatch) {
    const token = mentionMatch[1]!;
    return {
      kind: 'mention',
      from: safePos - token.length,
      to: safePos,
      query: mentionMatch[2] ?? '',
    };
  }

  return null;
}

export function filterSlashBeats(query: string): SlashBeatCommand[] {
  const term = query.trim().toLocaleLowerCase();
  if (!term) return [...SLASH_SCENE_BEATS];
  return SLASH_SCENE_BEATS.filter(
    (item) =>
      item.label.toLocaleLowerCase().includes(term) ||
      item.hint.toLocaleLowerCase().includes(term) ||
      item.keywords.some((kw) => kw.toLocaleLowerCase().includes(term)),
  );
}

export function filterMentionEntities(
  entities: readonly ContextEntityCard[],
  query: string,
): ContextEntityCard[] {
  const term = query.trim().toLocaleLowerCase();
  if (!term) return [...entities];
  return entities.filter(
    (item) =>
      item.name.toLocaleLowerCase().includes(term) ||
      item.kindLabel.toLocaleLowerCase().includes(term),
  );
}

export type PatchMergeMode = 'append' | 'replace_selection' | 'replace_all';

/**
 * Pure merge helper for ADR-001 AI Patch Layer -> Draft buffer (never writes Canon directly).
 */
export function mergeAiPatchIntoDraft(
  currentDraft: string,
  patchText: string,
  mode: PatchMergeMode,
  selection?: { from: number; to: number },
): string {
  const cleanPatch = patchText.trim();
  if (!cleanPatch) return currentDraft;

  if (mode === 'replace_all') return cleanPatch;
  if (mode === 'replace_selection' && selection && selection.to > selection.from) {
    const from = Math.max(0, Math.min(selection.from, currentDraft.length));
    const to = Math.max(from, Math.min(selection.to, currentDraft.length));
    return `${currentDraft.slice(0, from)}${cleanPatch}${currentDraft.slice(to)}`;
  }

  // Default: append smoothly with paragraph break
  if (!currentDraft.trim()) return cleanPatch;
  const separator = currentDraft.endsWith('\n\n')
    ? ''
    : currentDraft.endsWith('\n')
      ? '\n'
      : '\n\n';
  return `${currentDraft}${separator}${cleanPatch}`;
}
