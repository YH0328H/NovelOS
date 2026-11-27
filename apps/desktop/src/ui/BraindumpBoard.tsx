import { useState } from 'react';
import type { DesktopOperations } from '../../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from '../workspace-api';
import { useToast } from './ToastProvider';

type Scope = { projectId: string; branchId: string };
type BraindumpItem = DesktopOperations['braindump.generate'][1]['items'][number];

const TARGET_OPTIONS: { id: string; label: string }[] = [
  { id: 'outline', label: '三幕章纲' },
  { id: 'characters', label: '人物卡草案' },
  { id: 'world', label: '世界观规则' },
  { id: 'plotlines', label: '暗线伏笔' },
];

const KIND_LABELS: Record<BraindumpItem['kind'], string> = {
  outline: '大纲节拍',
  character: '人物卡',
  world: '世界观',
  plotline: '暗线伏笔',
};

export function BraindumpBoard({
  scope,
  readOnly,
  onAdopted,
}: {
  scope: Scope;
  readOnly: boolean;
  onAdopted?: () => void;
}) {
  const { push } = useToast();
  const [rawIdea, setRawIdea] = useState('');
  const [targets, setTargets] = useState<string[]>(['outline', 'characters', 'world', 'plotlines']);
  const [busy, setBusy] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const [items, setItems] = useState<BraindumpItem[]>([]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [providerMeta, setProviderMeta] = useState<string>('');

  const toggleTarget = (id: string) => {
    setTargets((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const generate = async () => {
    if (!rawIdea.trim()) {
      push('请先粘贴或输入一段原始脑洞灵感。', { tone: 'info' });
      return;
    }
    setBusy(true);
    try {
      const res = await workspace('braindump.generate', {
        ...scope,
        rawIdea: rawIdea.trim(),
        targets: targets.length ? targets : ['outline', 'characters', 'world', 'plotlines'],
        modelRole: 'writer',
      });
      setItems(res.items);
      const sel: Record<string, boolean> = {};
      for (const it of res.items) sel[it.id] = true;
      setSelected(sel);
      setProviderMeta(`${res.provider} · ${res.model}`);
      push(`已拆解出 ${res.items.length} 张草案卡片，请勾选需要入库的项目。`, { tone: 'success' });
    } catch (err) {
      push(explain(err), { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const adoptSelected = async () => {
    const picked = items.filter((it) => selected[it.id]);
    if (!picked.length) {
      push('请至少勾选一张草案卡片。', { tone: 'info' });
      return;
    }
    setAdopting(true);
    try {
      const res = await workspace('braindump.adopt', {
        ...scope,
        items: picked.map((it) => ({
          kind: it.kind,
          title: it.title,
          summary: it.summary,
          trackName: it.trackName,
          chapterIndex: it.chapterIndex,
          keys: it.keys,
        })),
      });
      push(
        `已采纳 ${res.adoptedCount} 项（新增 ${res.createdBeats} 个泳道节拍、${res.createdLoreEntries} 条世界书设定，均未直接修改正史）。`,
        { tone: 'success' },
      );
      onAdopted?.();
    } catch (err) {
      push(explain(err), { tone: 'error' });
    } finally {
      setAdopting(false);
    }
  };

  const selectedCount = items.filter((it) => selected[it.id]).length;

  return (
    <section className="card" style={{ display: 'grid', gap: 12 }}>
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
          <h3 style={{ margin: 0 }}>灵感墙 · Braindump</h3>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
            粘贴零散脑洞、世界观碎片或剧情反转，一键拆解为大纲/人物/世界观/暗线草案，逐项勾选入库（绝不绕过审批修改正史）。
          </p>
        </div>
        {providerMeta && <span className="pill">{providerMeta}</span>}
      </div>

      <textarea
        rows={4}
        value={rawIdea}
        disabled={readOnly || busy}
        onChange={(e) => setRawIdea(e.target.value)}
        placeholder="例如：「林烬」在蒸汽朋克长安城做钟表学徒，意外发现每拨慢一分钟就能回溯现实，但代价是随机遗忘一位亲友……"
        style={{ width: '100%', resize: 'vertical' }}
      />

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {TARGET_OPTIONS.map((opt) => {
            const on = targets.includes(opt.id);
            return (
              <button
                key={opt.id}
                type="button"
                className={on ? 'primary' : 'secondary'}
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => toggleTarget(opt.id)}
              >
                {on ? '✓ ' : ''}
                {opt.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="primary"
          disabled={readOnly || busy || !rawIdea.trim()}
          onClick={() => void generate()}
        >
          {busy ? '正在拆解灵感…' : '一键拆解为结构化草案'}
        </button>
      </div>

      {items.length > 0 && (
        <div style={{ display: 'grid', gap: 10 }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <strong style={{ fontSize: 13 }}>
              拆解结果（已勾选 {selectedCount} / {items.length}）
            </strong>
            <button
              type="button"
              className="primary"
              disabled={readOnly || adopting || selectedCount === 0}
              onClick={() => void adoptSelected()}
            >
              {adopting ? '正在入库…' : `采纳所选 ${selectedCount} 项到泳道与世界书`}
            </button>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
              gap: 10,
            }}
          >
            {items.map((item) => {
              const checked = Boolean(selected[item.id]);
              return (
                <label
                  key={item.id}
                  style={{
                    display: 'grid',
                    gap: 6,
                    padding: 12,
                    borderRadius: 'var(--radius-md)',
                    border: checked
                      ? '1px solid var(--accent-primary)'
                      : '1px solid var(--border-subtle)',
                    background: 'var(--surface-elevated)',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setSelected((prev) => ({ ...prev, [item.id]: e.target.checked }))
                      }
                    />
                    <span className="pill" style={{ fontSize: 11 }}>
                      {KIND_LABELS[item.kind]}
                    </span>
                    <span className="muted" style={{ fontSize: 11, marginInlineStart: 'auto' }}>
                      第 {item.chapterIndex} 章 · {item.trackName}
                    </span>
                  </div>
                  <strong style={{ fontSize: 14 }}>{item.title}</strong>
                  <p className="muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.55 }}>
                    {item.summary}
                  </p>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
