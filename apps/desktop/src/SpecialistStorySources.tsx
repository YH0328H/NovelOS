import type { SpecialistResult, StoryKind } from '../../../packages/shared-types/desktop-workspace';

export const storyRoute: Record<StoryKind, string> = {
  chapter: 'writing',
  character: 'characters',
  character_relationship: 'characters',
  world_entity: 'world',
  narrative_event: 'timeline',
  story_arc: 'plot',
  story_fact: 'plot',
  foreshadowing: 'plot',
};

export function SpecialistStorySources({
  sources,
}: {
  sources?: SpecialistResult['storySources'];
}) {
  if (!sources?.length) return null;
  return (
    <details>
      <summary>参考的关联档案</summary>
      <ul>
        {sources.map((source) => (
          <li key={`${source.id}:${source.direction}:${source.role}`}>
            <a href={`#/${storyRoute[source.kind]}?id=${source.id}&version=${source.version}`}>
              {source.title} · 版本 {source.version}
            </a>{' '}
            · {source.direction === 'incoming' ? '引用目标' : '被目标引用'}
          </li>
        ))}
      </ul>
    </details>
  );
}
