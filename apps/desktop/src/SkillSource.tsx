import { useState } from 'react';
import type { DesktopOperations } from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

type SkillQuery = DesktopOperations['skill.read'][0];

export function SkillSource({ query, name }: { query: SkillQuery; name?: string }) {
  const key = `${query.projectId}:${query.branchId}:${query.id}:${query.version}`;
  return <SkillRevision key={key} query={query} name={name} />;
}

function SkillRevision({ query, name }: { query: SkillQuery; name?: string }) {
  const [skill, setSkill] = useState<DesktopOperations['skill.read'][1]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function toggle() {
    if (skill) {
      setSkill(undefined);
      return;
    }
    setBusy(true);
    setError('');
    try {
      setSkill(await workspace('skill.read', query));
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div aria-busy={busy}>
      <p>
        创作技能：{skill?.name ?? name ?? query.id} · 版本 {query.version}{' '}
        <button type="button" disabled={busy} aria-expanded={!!skill} onClick={() => void toggle()}>
          {skill ? '收起技能原文' : '查看技能原文'}
        </button>
      </p>
      {error && <p role="alert">{error}</p>}
      {skill && (
        <label>
          技能指引
          <textarea readOnly rows={4} value={skill.instruction} />
        </label>
      )}
    </div>
  );
}
