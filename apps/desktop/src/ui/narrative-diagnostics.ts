import type { StoryDraftRevision } from '../../../../packages/shared-types/desktop-workspace';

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
