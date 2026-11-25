export type SplitRule = 'auto' | 'markdown' | 'cn_chapter' | 'single';

export type ParsedChapter = {
  order: number;
  title: string;
  content: string;
  chars: number;
  bytes: number;
  oversized: boolean;
};

export const MAX_IMPORT_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_CHAPTER_CONTENT_BYTES = 256 * 1024;
export const MAX_IMPORT_CHAPTERS = 200;

const MD_HEADING = /^#{1,3}[ \t]+(.+?)[ \t]*#*$/;
const CN_HEADING = /^(第[零一二三四五六七八九十百千万两〇\d]+[章节回卷部](?:[ \t:：·\-—].*)?)$/;
const EN_HEADING = /^(Chapter[ \t]+\d+(?:[ \t:.\-—].*)?)$/i;

function matchHeading(line: string, rule: SplitRule): string | null {
  if (rule === 'single') return null;
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (rule === 'markdown' || rule === 'auto') {
    const md = MD_HEADING.exec(trimmed);
    if (md) return md[1].trim();
  }
  if (rule === 'cn_chapter' || rule === 'auto') {
    const cn = CN_HEADING.exec(trimmed);
    if (cn) return cn[1].trim();
  }
  if (rule === 'auto') {
    const en = EN_HEADING.exec(trimmed);
    if (en) return en[1].trim();
  }
  return null;
}

function clampTitle(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\x00-\x1f]/g, ' ').trim() || fallback;
  return Array.from(cleaned).slice(0, 120).join('');
}

export function splitManuscriptChapters(
  rawText: string,
  options?: { rule?: SplitRule; startOrder?: number; fallbackTitle?: string },
): ParsedChapter[] {
  if (rawText.includes('\0')) {
    throw new Error('文件包含非法空字符（NUL），无法导入。');
  }
  const rule = options?.rule ?? 'auto';
  const startOrder = Math.max(0, Math.floor(options?.startOrder ?? 1));
  const fallbackTitle = options?.fallbackTitle?.trim() || '导入章节';
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];

  const buckets: { title: string; lines: string[] }[] = [];
  let current: { title: string; lines: string[] } | null = null;

  for (const line of normalized.split('\n')) {
    const heading = matchHeading(line, rule);
    if (heading !== null) {
      if (current && current.lines.join('\n').trim()) {
        buckets.push(current);
      }
      current = { title: heading, lines: [] };
      continue;
    }
    if (!current) {
      current = { title: rule === 'single' ? fallbackTitle : '序章', lines: [] };
    }
    current.lines.push(line);
  }
  if (current && current.lines.join('\n').trim()) {
    buckets.push(current);
  }

  if (buckets.length === 1 && buckets[0].title === '序章' && rule !== 'single') {
    buckets[0].title = fallbackTitle;
  }

  if (buckets.length > MAX_IMPORT_CHAPTERS) {
    throw new Error(`单次最多导入 ${MAX_IMPORT_CHAPTERS} 章，请拆分文件后分批导入。`);
  }

  const encoder = new TextEncoder();
  return buckets.map((bucket, index) => {
    const content = bucket.lines.join('\n').trim();
    const bytes = encoder.encode(content).byteLength;
    return {
      order: startOrder + index,
      title: clampTitle(bucket.title, `${fallbackTitle} ${index + 1}`),
      content,
      chars: Array.from(content.replace(/\s+/g, '')).length,
      bytes,
      oversized: bytes > MAX_CHAPTER_CONTENT_BYTES,
    };
  });
}
