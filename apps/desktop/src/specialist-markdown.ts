import type {
  SavedAnalysis,
  SpecialistCitation,
  SpecialistEvaluation,
  SpecialistResult,
} from '../../../packages/shared-types/desktop-workspace';
import { explain } from './workspace-api.ts';

export const dimensions: Record<string, string> = {
  intent: '任务意图',
  evidence: '证据依据',
  constraints: '世界约束',
  consequences: '世界后果',
  motivation: '人物动机',
  relationships: '人物关系',
  causality: '情节因果',
  payoff: '铺垫与回收',
  downstream: '影响范围',
  uncertainty: '不确定性',
  fidelity: '来源保真',
  inference: '事实与推断',
};
export const judgments = { supported: '有依据', concern: '需留意', insufficient: '依据不足' };

export function evaluationFailure(
  evaluation: Exclude<SpecialistEvaluation, { status: 'reviewed' }>,
) {
  return evaluation.status === 'invalid'
    ? '复核返回的维度或引文未通过校验。'
    : explain(evaluation.reason);
}

const blockquote = (quote: string) =>
  quote
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');

export function researchCitationMarkdown(
  citations?: SpecialistCitation[],
  pack?: SpecialistResult['knowledgePack'],
) {
  const scope = pack ? [`\n限定知识包：${pack.name} · ${pack.id} · 版本 ${pack.version}\n`] : [];
  if (!citations?.length) return scope;
  return [
    ...scope,
    '\n### 外部研究引文\n\n',
    ...citations.flatMap((citation) => [
      `${citation.title} · ${citation.source}\n`,
      `资料 ${citation.id} · 版本 ${citation.version}\n`,
      citation.pack_id ? `知识包 ${citation.pack_id} · 版本 ${citation.pack_version}\n` : '',
      '\n',
      blockquote(citation.quote),
      '\n\n',
    ]),
  ];
}

export function evaluationMarkdown(evaluation?: SpecialistEvaluation): string[] {
  if (!evaluation) return [];
  return [
    '\n### 独立复核\n\n',
    ...(evaluation.status === 'reviewed'
      ? [
          `${evaluation.trace.provider} / ${evaluation.trace.model}\n\n`,
          ...evaluation.items.map(
            (item) =>
              `- ${dimensions[item.dimension]} · ${judgments[item.judgment]}：${item.rationale}${item.quote ? `（引文：${item.quote}）` : ''}\n`,
          ),
        ]
      : [`未完成：${evaluationFailure(evaluation)}\n`]),
  ];
}

export function storySourcesMarkdown(sources?: SpecialistResult['storySources']): string[] {
  if (!sources?.length) return [];
  return [
    '\n### 参考的关联档案（草稿）\n\n',
    ...sources.map(
      (source) =>
        `- ${source.title.replace(/\s+/g, ' ')} · ${source.id} · 版本 ${source.version} · ${source.direction === 'incoming' ? '引用目标' : '被目标引用'} (${source.role})\n`,
    ),
  ];
}

export function analysisMarkdown({ id, savedAt, report }: SavedAnalysis): string[] {
  return [
    `## 影响分析 · ${id}\n\n来源档案：${report.targetId} · 版本 ${report.targetVersion}\n\n已归档：${savedAt}\n\n`,
    `生成模型：${report.trace.provider} / ${report.trace.model}\n\n`,
    report.definition
      ? `专业 Agent：${report.definition.name} · ${report.definition.id} · 版本 ${report.definition.version}\n\n`
      : '',
    report.skill
      ? `创作技能：${report.skill.name} · ${report.skill.id} · 版本 ${report.skill.version}\n\n`
      : '',
    report.summary,
    '\n\n',
    report.analysis,
    '\n\n档案草稿引文：\n\n',
    blockquote(report.source_quote),
    '\n\n',
    ...report.caveats.map((item) => `- ${item}\n`),
    ...researchCitationMarkdown(report.researchCitations, report.knowledgePack),
    ...storySourcesMarkdown(report.storySources),
    ...(report.researchSources?.length
      ? [
          '\n### 本次任务读取的资料\n\n',
          ...report.researchSources.map(
            (source) =>
              `- ${source.title} · ${source.source} · ${source.id} · 版本 ${source.version}${source.pack_id ? ` · 知识包 ${source.pack_id} · 版本 ${source.pack_version}` : ''}\n`,
          ),
        ]
      : []),
    ...evaluationMarkdown(report.evaluation),
    '\n',
  ];
}
