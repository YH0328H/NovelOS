import { useEffect, useState } from 'react';
import type { StyleLayer, StyleRevision } from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';
import { StyleExperience } from './StyleExperience';

const titles = { author: '作者风格', project: '作品风格', chapter: '章节风格' };

export function StyleProfile({ projectId, branchId, layer, chapterId = null, readOnly }: {
  projectId: string; branchId: string; layer: StyleLayer; chapterId?: string | null; readOnly: boolean;
}) {
  const [head, setHead] = useState<StyleRevision | null>();
  const [past, setPast] = useState<StyleRevision>();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty = draft !== (head?.content ?? '');
  const scope = { projectId, branchId, layer, chapterId };

  useEffect(() => {
    let active = true;
    void workspace('style.read', { projectId, branchId, layer, chapterId, version: null }).then(
      (result) => { if (active) { setHead(result); setDraft(result?.content ?? ''); } },
      (cause: unknown) => { if (active) setError(explain(cause)); },
    );
    return () => { active = false; };
  }, [projectId, branchId, layer, chapterId]);

  async function run(op: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await op(); }
    catch (cause) { setError(explain(cause)); }
    finally { setBusy(false); }
  }

  async function save(content: string, frozen: boolean) {
    const revised = await workspace('style.save', { ...scope, content, frozen,
      commandId: crypto.randomUUID(), expected: head?.version ?? 0 });
    setHead(revised);
    setDraft(revised.content);
    setPast(undefined);
  }

  async function history(version: number) {
    setPast((await workspace('style.read', { ...scope, version })) ?? undefined);
  }

  return <section className="story-history" aria-label={titles[layer]} data-unsaved-work={dirty || undefined}>
    <h3>{titles[layer]}</h3>
    {error && <p role="alert">{error}</p>}
    <label>{head ? `版本 ${head.version}${head.frozen ? ' · 已冻结' : ''}` : '风格偏好'}
      <textarea rows={5} maxLength={3000} value={draft} onChange={(event) => setDraft(event.currentTarget.value)}
        readOnly={readOnly || busy || head === undefined || head?.frozen} />
    </label>
    <div className="work-row">
      {!readOnly && <>
        <button type="button" disabled={busy || !dirty || head?.frozen || head === undefined}
          onClick={() => void run(() => save(draft, false))}>保存风格版本</button>
        <button type="button" disabled={busy || dirty || !head}
          onClick={() => head && void run(() => save(head.content, !head.frozen))}>{head?.frozen ? '解冻' : '冻结'}</button>
      </>}
      {head && head.version > 1 && <button type="button" disabled={busy}
        onClick={() => void run(() => history(head.version - 1))}>查看历史</button>}
    </div>
    {past && head && <>
      <label>历史版本 {past.version}<textarea rows={5} readOnly value={past.content} /></label>
      <div className="work-row">
        <button type="button" disabled={busy || past.version <= 1} onClick={() => void run(() => history(past.version - 1))}>更早版本</button>
        <button type="button" disabled={busy || past.version >= head.version - 1} onClick={() => void run(() => history(past.version + 1))}>较新版本</button>
        {!readOnly && <button type="button" disabled={busy || dirty || head.frozen || past.content === head.content}
          onClick={() => window.confirm(`将风格版本 ${past.version} 恢复为新版本？`) && void run(() => save(past.content, false))}>恢复为新版本</button>}
      </div>
    </>}
    {layer === 'project' && <StyleExperience key={branchId} scope={{ projectId, branchId }}
      stage={readOnly || busy || head === undefined || head?.frozen ? undefined : (candidate) => {
        const next = [draft.trim(), candidate].filter(Boolean).join('\n');
        if (draft.split('\n').includes(candidate)) return;
        if (next.length > 3000) { setError('风格档案已接近长度上限，请先精简现有内容。'); return; }
        setError(''); setDraft(next);
      }} />}
  </section>;
}
