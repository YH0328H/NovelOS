import type { KnowledgeMember } from '../../../packages/shared-types/desktop-workspace';

export function composeKnowledgeMembers(
  existing: readonly KnowledgeMember[],
  incoming: readonly KnowledgeMember[],
) {
  const members = new Map(existing.map((member) => [member.id, member]));
  const conflicts: { existing: KnowledgeMember; incoming: KnowledgeMember }[] = [];
  for (const candidate of incoming) {
    const current = members.get(candidate.id);
    if (!current) members.set(candidate.id, candidate);
    else if (current.version !== candidate.version)
      conflicts.push({ existing: current, incoming: candidate });
  }
  return { members: [...members.values()], conflicts };
}
