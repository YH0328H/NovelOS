import type {
  ChapterContext,
  ChapterSource,
} from '../../../packages/shared-types/desktop-workspace';

export type ManuscriptStats = {
  totalChars: number;
  nonSpaceChars: number;
  paragraphs: number;
};

export function countManuscriptStats(text: string): ManuscriptStats {
  const totalChars = Array.from(text).length;
  const nonSpaceChars = Array.from(text.replace(/\s+/g, '')).length;
  const paragraphs = text
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean).length;
  return { totalChars, nonSpaceChars, paragraphs };
}

export type QuoteLocation = {
  start: number;
  end: number;
  occurrences: number;
  matchIndex: number;
};

export function locateQuoteRange(
  manuscript: string,
  quote: string,
  occurrence = 0,
): QuoteLocation | null {
  if (!quote) return null;
  const starts: number[] = [];
  let cursor = 0;
  while (cursor <= manuscript.length) {
    const found = manuscript.indexOf(quote, cursor);
    if (found < 0) break;
    starts.push(found);
    cursor = found + Math.max(1, quote.length);
  }
  if (!starts.length) return null;
  const matchIndex = ((occurrence % starts.length) + starts.length) % starts.length;
  const start = starts[matchIndex];
  return { start, end: start + quote.length, occurrences: starts.length, matchIndex };
}

export type ManuscriptDiffSegments = {
  older: { prefix: string; changed: string; suffix: string };
  current: { prefix: string; changed: string; suffix: string };
};

export function diffManuscript(olderText: string, currentText: string): ManuscriptDiffSegments {
  const a = Array.from(olderText);
  const b = Array.from(currentText);
  let head = 0;
  let tail = 0;
  while (head < Math.min(a.length, b.length) && a[head] === b[head]) head++;
  while (
    tail < Math.min(a.length, b.length) - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  return {
    older: {
      prefix: a.slice(0, head).join(''),
      changed: a.slice(head, a.length - tail).join(''),
      suffix: a.slice(a.length - tail).join(''),
    },
    current: {
      prefix: b.slice(0, head).join(''),
      changed: b.slice(head, b.length - tail).join(''),
      suffix: b.slice(b.length - tail).join(''),
    },
  };
}

export type LayerSummary = {
  layer: 'L1' | 'L2' | 'L3' | 'L4';
  label: string;
  count: number;
};

export type ContextManifestDigest = {
  bytesUsed: number;
  byteBudget: number;
  budgetPercent: number;
  totalSources: number;
  layers: LayerSummary[];
  omittedCount: number;
  conflictCount: number;
  withheldFacts: number;
  knowledgePackName: string | null;
};

const layerLabels: Record<'L1' | 'L2' | 'L3' | 'L4', string> = {
  L1: 'L1 正史锁定',
  L2: 'L2 分支设定与风格',
  L3: 'L3 局部情节与角色',
  L4: 'L4 历史正文与研究',
};

export function summarizeContextManifest(
  manifest: ChapterContext['manifest'],
  sources: ChapterSource[],
): ContextManifestDigest {
  const counts: Record<'L1' | 'L2' | 'L3' | 'L4', number> = { L1: 0, L2: 0, L3: 0, L4: 0 };
  for (const source of sources) {
    counts[source.layer] += 1;
  }
  const budgetPercent =
    manifest.byte_budget > 0
      ? Math.min(100, Math.round((manifest.bytes_used / manifest.byte_budget) * 100))
      : 0;
  return {
    bytesUsed: manifest.bytes_used,
    byteBudget: manifest.byte_budget,
    budgetPercent,
    totalSources: sources.length,
    layers: (['L1', 'L2', 'L3', 'L4'] as const).map((layer) => ({
      layer,
      label: layerLabels[layer],
      count: counts[layer],
    })),
    omittedCount: manifest.omitted.length,
    conflictCount: manifest.conflicts?.length ?? 0,
    withheldFacts: manifest.viewpoint?.withheld_facts ?? 0,
    knowledgePackName: manifest.knowledge_pack
      ? `${manifest.knowledge_pack.name} · v${manifest.knowledge_pack.version}`
      : null,
  };
}
