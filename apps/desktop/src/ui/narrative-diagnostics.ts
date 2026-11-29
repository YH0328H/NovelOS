import type { StoryDraftRevision } from '../../../../packages/shared-types/desktop-workspace';

const proseClicheTips: Record<string, string> = {
  不禁: '试着删去“不禁”，看看人物的动作能否独自传达情绪。',
  仿佛: '比较的两样东西有什么共同细节？可以把它写得更具体。',
  一抹: '这道颜色或神情落在哪里，又怎样变化？',
  嘴角勾起: '这个人物此刻为什么笑？可以用一句话或一个符合其习惯的动作来写。',
  空气仿佛凝固: '留意停顿时仍能听见的声音，让读者自己感到紧张。',
  眼中闪过: '旁人从视线的停留或躲闪中，能看出什么？',
  淡淡一笑: '对方看到这个笑，会继续追问，还是收回原本要说的话？',
  深吸一口气: '留意呼吸前后的动作，看看哪一个更能表现人物的犹豫或决心。',
  心中涌起: '此刻人物最先想起哪件事？可以用这段记忆承接情绪。',
};

const proseClichePattern = new RegExp(
  Object.keys(proseClicheTips)
    .sort((a, b) => b.length - a.length)
    .join('|'),
  'gu',
);

export type ProseClicheHit = { phrase: string; count: number; offsets: number[]; tip: string };

/** Offsets use UTF-16 code units, matching the chapter editor's document positions. */
export function scanProseCliches(text: string): { hits: ProseClicheHit[]; total: number } {
  const byPhrase = new Map<string, ProseClicheHit>();
  let total = 0;
  for (const match of text.matchAll(proseClichePattern)) {
    const phrase = match[0];
    let hit = byPhrase.get(phrase);
    if (!hit) {
      hit = { phrase, count: 0, offsets: [], tip: proseClicheTips[phrase] };
      byPhrase.set(phrase, hit);
    }
    hit.offsets.push(match.index);
    hit.count++;
    total++;
  }
  return { hits: [...byPhrase.values()], total };
}

export type TimelineConflict = {
  id: string;
  kind: 'duplicate_order' | 'spatial_clash' | 'missing_order';
  message: string;
  eventIds: readonly string[];
};

/**
 * Read-only spacetime consistency diagnostic for Timeline events.
 * Surfaces issues without ever mutating drafts or canon automatically.
 */
export function analyzeTimelineConflicts(
  events: readonly StoryDraftRevision[],
): TimelineConflict[] {
  const conflicts: TimelineConflict[] = [];
  const byOrder = new Map<number, StoryDraftRevision[]>();
  const unordered: StoryDraftRevision[] = [];

  for (const ev of events) {
    if (ev.kind !== 'narrative_event') continue;
    if (ev.order === null) {
      unordered.push(ev);
      continue;
    }
    const bucket = byOrder.get(ev.order) ?? [];
    bucket.push(ev);
    byOrder.set(ev.order, bucket);
  }

  for (const [order, bucket] of [...byOrder.entries()].sort((a, b) => a[0] - b[0])) {
    if (bucket.length < 2) continue;

    // Detect same participant appearing in different locations at the exact same timeline slot
    const participantLocations = new Map<string, Set<string>>();
    for (const ev of bucket) {
      const locs = ev.references.location ?? [];
      for (const pid of ev.references.participants ?? []) {
        const set = participantLocations.get(pid) ?? new Set<string>();
        for (const loc of locs) set.add(loc);
        participantLocations.set(pid, set);
      }
    }

    const hasSpatialClash = [...participantLocations.values()].some((locs) => locs.size > 1);
    if (hasSpatialClash) {
      conflicts.push({
        id: `spatial:${order}`,
        kind: 'spatial_clash',
        message: `时间序号 #${order} 存在时空冲突：同一参与人物同时出现在多个不同地点（${bucket.map((e) => e.title).join(' / ')}）`,
        eventIds: bucket.map((e) => e.id),
      });
    } else {
      conflicts.push({
        id: `dup:${order}`,
        kind: 'duplicate_order',
        message: `时间序号 #${order} 存在 ${bucket.length} 个并行事件：${bucket.map((e) => e.title).join(' / ')}`,
        eventIds: bucket.map((e) => e.id),
      });
    }
  }

  if (unordered.length > 0) {
    conflicts.push({
      id: 'missing:order',
      kind: 'missing_order',
      message: `${unordered.length} 个时间线事件尚未指定时序编号（${unordered
        .slice(0, 3)
        .map((e) => e.title)
        .join('、')}${unordered.length > 3 ? '等' : ''}）`,
      eventIds: unordered.map((e) => e.id),
    });
  }

  return conflicts;
}

export type ForeshadowingArcStatus = 'resolved' | 'planted_only' | 'unplanted';

export function classifyForeshadowing(record: StoryDraftRevision): {
  status: ForeshadowingArcStatus;
  label: string;
  plantedCount: number;
  payoffCount: number;
} {
  const plantedCount = record.references.planted?.length ?? 0;
  const payoffCount = record.references.payoff?.length ?? 0;
  if (plantedCount > 0 && payoffCount > 0) {
    return {
      status: 'resolved',
      label: `已回收 (${plantedCount}→${payoffCount})`,
      plantedCount,
      payoffCount,
    };
  }
  if (plantedCount > 0) {
    return {
      status: 'planted_only',
      label: `未回收 (已埋 ${plantedCount})`,
      plantedCount,
      payoffCount,
    };
  }
  return { status: 'unplanted', label: '待埋设', plantedCount, payoffCount };
}
