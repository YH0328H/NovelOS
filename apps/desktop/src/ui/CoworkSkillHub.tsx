import { useCallback, useEffect, useState } from 'react';
import type { DesktopOperations } from '../../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from '../workspace-api';
import { downloadMarkdown } from '../workspace-export';
import { ConfirmButton } from './ConfirmPopover';
import { useToast } from './ToastProvider';

type Scope = { projectId: string; branchId: string };
type MountItem = DesktopOperations['cowork.listMounts'][1][number];
type ScanResult = DesktopOperations['cowork.scan'][1];
type SkillList = DesktopOperations['skills.list'][1];

const STATUS_BADGE: Record<ScanResult['files'][number]['status'], string> = {
  synced: '已同步',
  modified: '本机已修改',
  local_only: '仅本机存在',
  workspace_only: '仅工作区草稿',
};

export function CoworkSkillHub({ scope, readOnly }: { scope: Scope; readOnly: boolean }) {
  const { push } = useToast();
  const [tab, setTab] = useState<'cowork' | 'skills'>('cowork');

  // Cowork state
  const [mounts, setMounts] = useState<MountItem[]>([]);
  const [label, setLabel] = useState('');
  const [dirPath, setDirPath] = useState('');
  const [activeScan, setActiveScan] = useState<ScanResult | null>(null);
  const [checkedFiles, setCheckedFiles] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);

  // SKILL.md state
  const [skills, setSkills] = useState<SkillList | null>(null);
  const [skillDraft, setSkillDraft] = useState(
    '---\nslug: custom-writing-rule\nname: 我的专属文风规范\ndescription: 保持克制冷峻的叙事腔调\nagent_role: writer\ntriggers: [润色, 改写]\n---\n\n# 写作原则\n- 多用具体意象与动词，少用抽象形容词。\n',
  );

  const loadMounts = useCallback(async () => {
    try {
      const res = await workspace('cowork.listMounts', scope);
      setMounts(res);
    } catch (err) {
      push(explain(err), { tone: 'error' });
    }
  }, [scope, push]);

  const loadSkills = useCallback(async () => {
    try {
      const res = await workspace('skills.list', scope);
      setSkills(res);
    } catch (err) {
      push(explain(err), { tone: 'error' });
    }
  }, [scope, push]);

  useEffect(() => {
    void loadMounts();
    void loadSkills();
  }, [loadMounts, loadSkills]);

  const addMount = async () => {
    if (!dirPath.trim()) {
      push('请填写本机书稿目录的完整路径。', { tone: 'info' });
      return;
    }
    setBusy(true);
    try {
      await workspace('cowork.mount', {
        ...scope,
        label: label.trim() || undefined,
        directoryPath: dirPath.trim(),
      });
      setLabel('');
      setDirPath('');
      push('本机 Cowork 目录已安全挂载。', { tone: 'success' });
      await loadMounts();
    } catch (err) {
      push(explain(err), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const scanMount = async (id: string) => {
    setBusy(true);
    try {
      const res = await workspace('cowork.scan', { ...scope, id });
      setActiveScan(res);
      const init: Record<string, boolean> = {};
      for (const f of res.files) {
        if (f.status === 'local_only' || f.status === 'modified') init[f.filename] = true;
      }
      setCheckedFiles(init);
    } catch (err) {
      push(explain(err), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const exportMount = async (id: string) => {
    setBusy(true);
    try {
      const res = await workspace('cowork.export', { ...scope, id });
      push(`已导出 ${res.exportedCount} 份 Markdown 草稿至本机目录。`, { tone: 'success' });
      await loadMounts();
      if (activeScan?.mountId === id) await scanMount(id);
    } catch (err) {
      push(explain(err), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const importSelected = async () => {
    if (!activeScan) return;
    const files = activeScan.files
      .filter((f) => checkedFiles[f.filename] && f.status !== 'workspace_only')
      .map((f) => f.filename);
    if (!files.length) {
      push('请勾选要导入为草稿的本机 Markdown 文件。', { tone: 'info' });
      return;
    }
    setBusy(true);
    try {
      const res = await workspace('cowork.import', {
        ...scope,
        id: activeScan.mountId,
        filenames: files,
      });
      push(`已将 ${res.importedCount} 份本机文件安全导入为工作区草稿。`, { tone: 'success' });
      await loadMounts();
      await scanMount(activeScan.mountId);
    } catch (err) {
      push(explain(err), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const importSkill = async () => {
    if (!skillDraft.trim()) return;
    setBusy(true);
    try {
      const saved = await workspace('skills.importMarkdown', {
        ...scope,
        markdown: skillDraft,
      });
      push(`技能「${saved.name}」已通过安全校验并注册到工作区。`, { tone: 'success' });
      await loadSkills();
    } catch (err) {
      push(explain(err), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const exportSkill = async (id: string) => {
    try {
      const res = await workspace('skills.exportMarkdown', { ...scope, id });
      downloadMarkdown(res.filename, [res.markdown]);
      push(`已导出 ${res.filename}。`, { tone: 'success' });
    } catch (err) {
      push(explain(err), { tone: 'error' });
    }
  };

  return (
    <section className="card" style={{ display: 'grid', gap: 14 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h3 style={{ margin: 0 }}>本地目录 Cowork &amp; SKILL.md 技能生态</h3>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
            授权挂载本机 Markdown 书稿目录做双向哈希差异审计，或以标准 YAML Frontmatter 的{' '}
            <code>SKILL.md</code> 导入/导出专业写作技能包。
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className={tab === 'cowork' ? 'primary' : 'secondary'}
            onClick={() => setTab('cowork')}
          >
            本地目录 Cowork
          </button>
          <button
            type="button"
            className={tab === 'skills' ? 'primary' : 'secondary'}
            onClick={() => setTab('skills')}
          >
            SKILL.md 技能包
          </button>
        </div>
      </div>

      {tab === 'cowork' && (
        <div style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '180px 1fr auto', gap: 8 }}>
            <input
              type="text"
              placeholder="目录别名（如：第一卷手稿）"
              value={label}
              disabled={readOnly || busy}
              onChange={(e) => setLabel(e.target.value)}
            />
            <input
              type="text"
              placeholder="本机文件夹路径（例如 D:\Novels\MyBook，禁止磁盘根目录或系统目录）"
              value={dirPath}
              disabled={readOnly || busy}
              onChange={(e) => setDirPath(e.target.value)}
            />
            <button
              type="button"
              className="primary"
              disabled={readOnly || busy || !dirPath.trim()}
              onClick={() => void addMount()}
            >
              挂载目录
            </button>
          </div>

          {mounts.length === 0 ? (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              尚未挂载本机目录。挂载后可随时扫描本地 Markdown 变更，按需导入为工作区草稿或导出备份。
            </p>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              {mounts.map((m) => (
                <div
                  key={m.id}
                  style={{
                    padding: 12,
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--surface-elevated)',
                    border: '1px solid var(--border-subtle)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <strong>{m.label}</strong>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {m.directoryPath}
                    </div>
                    {m.lastSummary && (
                      <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                        最近同步：{m.lastSummary}
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void scanMount(m.id)}
                    >
                      扫描差异
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={readOnly || busy}
                      onClick={() => void exportMount(m.id)}
                    >
                      导出草稿到目录
                    </button>
                    {!readOnly && (
                      <ConfirmButton
                        label="解除挂载"
                        confirmLabel="确认解除"
                        className="secondary"
                        onConfirm={() =>
                          void workspace('cowork.unmount', { ...scope, id: m.id }).then(() => {
                            if (activeScan?.mountId === m.id) setActiveScan(null);
                            return loadMounts();
                          })
                        }
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {activeScan && (
            <div
              style={{
                padding: 12,
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border-subtle)',
                background: 'var(--surface-canvas)',
                display: 'grid',
                gap: 8,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <strong style={{ fontSize: 13 }}>
                  差异审计：{activeScan.directoryPath}（{activeScan.files.length} 个文件）
                </strong>
                <button
                  type="button"
                  className="primary"
                  disabled={readOnly || busy}
                  onClick={() => void importSelected()}
                >
                  导入勾选文件为草稿
                </button>
              </div>
              {activeScan.files.map((f) => (
                <label
                  key={f.filename}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    fontSize: 12,
                    padding: '4px 6px',
                  }}
                >
                  <input
                    type="checkbox"
                    disabled={f.status === 'workspace_only'}
                    checked={Boolean(checkedFiles[f.filename])}
                    onChange={(e) =>
                      setCheckedFiles((prev) => ({ ...prev, [f.filename]: e.target.checked }))
                    }
                  />
                  <span className="pill" style={{ fontSize: 11 }}>
                    {STATUS_BADGE[f.status]}
                  </span>
                  <strong>{f.filename}</strong>
                  <span className="muted" style={{ marginInlineStart: 'auto' }}>
                    {f.localChars} 字 · #{f.localHash}
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'skills' && (
        <div style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'grid', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>导入 / 编辑 SKILL.md 技能包</strong>
            <textarea
              rows={7}
              value={skillDraft}
              disabled={readOnly || busy}
              onChange={(e) => setSkillDraft(e.target.value)}
              style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="primary"
                disabled={readOnly || busy}
                onClick={() => void importSkill()}
              >
                校验并注册到工作区技能库
              </button>
            </div>
          </div>

          {skills && (
            <div style={{ display: 'grid', gap: 10 }}>
              {skills.custom.length > 0 && (
                <div style={{ display: 'grid', gap: 6 }}>
                  <strong style={{ fontSize: 13 }}>
                    已注册自定义技能（{skills.custom.length}）
                  </strong>
                  {skills.custom.map((sk) => (
                    <div
                      key={sk.id}
                      style={{
                        padding: 10,
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface-elevated)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <div>
                        <strong>{sk.name}</strong>{' '}
                        <span className="pill" style={{ fontSize: 11 }}>
                          {sk.agentRole}
                        </span>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {sk.description}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => void exportSkill(sk.id)}
                        >
                          导出 .SKILL.md
                        </button>
                        {!readOnly && (
                          <ConfirmButton
                            label="删除"
                            confirmLabel="确认删除"
                            className="secondary"
                            onConfirm={() =>
                              void workspace('skills.delete', { ...scope, id: sk.id }).then(() =>
                                loadSkills(),
                              )
                            }
                          />
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div style={{ display: 'grid', gap: 6 }}>
                <strong style={{ fontSize: 13 }}>
                  内置长篇创作专业模板（{skills.templates.length}）
                </strong>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
                    gap: 8,
                  }}
                >
                  {skills.templates.map((tpl) => (
                    <div
                      key={tpl.id}
                      style={{
                        padding: 10,
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface-elevated)',
                        border: '1px solid var(--border-subtle)',
                        display: 'grid',
                        gap: 6,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                        <strong style={{ fontSize: 13 }}>{tpl.name}</strong>
                        <span className="pill" style={{ fontSize: 10 }}>
                          {tpl.agentRole}
                        </span>
                      </div>
                      <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                        {tpl.description}
                      </p>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="secondary"
                          style={{ fontSize: 11, padding: '3px 8px' }}
                          onClick={() =>
                            setSkillDraft(
                              `---\nslug: ${tpl.slug}\nname: ${tpl.name}\ndescription: ${tpl.description}\nagent_role: ${tpl.agentRole}\ntriggers: [${tpl.triggers.join(', ')}]\n---\n\n${tpl.markdownBody}\n`,
                            )
                          }
                        >
                          载入编辑器
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          style={{ fontSize: 11, padding: '3px 8px' }}
                          onClick={() => void exportSkill(tpl.id)}
                        >
                          导出 SKILL.md
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
