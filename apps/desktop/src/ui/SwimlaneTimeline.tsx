import { useCallback, useEffect, useState } from 'react';
import type { DesktopOperations } from '../../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from '../workspace-api';
import { ConfirmButton } from './ConfirmPopover';
import { useToast } from './ToastProvider';

type Scope = { projectId: string; branchId: string };
type SwimlaneData = DesktopOperations['timeline.swimlane'][1];
type Beat = SwimlaneData['beats'][number];

export function SwimlaneTimeline({
  scope,
  readOnly,
  refreshKey = 0,
}: {
  scope: Scope;
  readOnly: boolean;
  refreshKey?: number;
}) {
  const { push } = useToast();
  const [data, setData] = useState<SwimlaneData | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeBacklink, setActiveBacklink] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    id?: string;
    trackId: string;
    trackName: string;
    trackColor: string;
    chapterIndex: number;
    title: string;
    summary: string;
    tension: number;
    status: 'planned' | 'drafted' | 'revised';
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await workspace('timeline.swimlane', scope);
      setData(res);
    } catch (err) {
      push(explain(err), { tone: 'error' });
    } finally {
      setLoading(false);
    }
  }, [scope, push]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const saveBeat = async () => {
    if (!editing || !editing.title.trim()) {
      push('请填写节拍标题。', { tone: 'info' });
      return;
    }
    try {
      await workspace('timeline.saveBeat', {
        ...scope,
        id: editing.id,
        trackId: editing.trackId,
        trackName: editing.trackName,
        trackColor: editing.trackColor,
        chapterIndex: editing.chapterIndex,
        actLabel: `第 ${editing.chapterIndex} 章`,
        title: editing.title.trim(),
        summary: editing.summary.trim(),
        tension: editing.tension,
        status: editing.status,
      });
      setEditing(null);
      push('剧情泳道节拍已保存。', { tone: 'success' });
      await load();
    } catch (err) {
      push(explain(err), { tone: 'error' });
    }
  };

  const deleteBeat = async (id: string) => {
    try {
      await workspace('timeline.deleteBeat', { ...scope, id });
      push('节拍已删除。', { tone: 'info' });
      await load();
    } catch (err) {
      push(explain(err), { tone: 'error' });
    }
  };

  const backlinkKeys = data ? Object.keys(data.backlinks) : [];
  const selectedRefs =
    data && activeBacklink && data.backlinks[activeBacklink] ? data.backlinks[activeBacklink] : [];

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
          <h3 style={{ margin: 0 }}>多线剧情泳道时间轴 · Swimlane &amp; [[双链]]</h3>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
            按章节与多剧情线（主线 / 人物成长 / 暗线伏笔 / 世界局势）矩阵排布；在标题或摘要中写{' '}
            <code>[[实体名]]</code> 即可自动建立双向反链索引。
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="secondary"
            disabled={loading}
            onClick={() => void load()}
          >
            {loading ? '刷新中…' : '刷新泳道'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={readOnly}
            onClick={() =>
              setEditing({
                trackId: 'main',
                trackName: '主线剧情',
                trackColor: '#6366f1',
                chapterIndex: (data?.chapters[data.chapters.length - 1] ?? 1) + 1,
                title: '',
                summary: '',
                tension: 3,
                status: 'planned',
              })
            }
          >
            + 新增章节节拍
          </button>
        </div>
      </div>

      {editing && (
        <div
          style={{
            display: 'grid',
            gap: 10,
            padding: 14,
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--accent-primary)',
            background: 'var(--surface-elevated)',
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px 120px 120px', gap: 8 }}>
            <input
              type="text"
              placeholder="节拍标题（支持 [[双链]]）"
              value={editing.title}
              onChange={(e) => setEditing({ ...editing, title: e.target.value })}
            />
            <input
              type="number"
              min={1}
              max={999}
              value={editing.chapterIndex}
              onChange={(e) =>
                setEditing({ ...editing, chapterIndex: Math.max(1, Number(e.target.value) || 1) })
              }
              title="章节号"
            />
            <select
              value={editing.trackId}
              onChange={(e) => {
                const found = data?.tracks.find((t) => t.id === e.target.value);
                setEditing({
                  ...editing,
                  trackId: e.target.value,
                  trackName: found?.name ?? e.target.value,
                  trackColor: found?.color ?? '#6366f1',
                });
              }}
            >
              {(data?.tracks ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <select
              value={editing.tension}
              onChange={(e) => setEditing({ ...editing, tension: Number(e.target.value) || 3 })}
            >
              {[1, 2, 3, 4, 5].map((lv) => (
                <option key={lv} value={lv}>
                  张力 {lv} / 5
                </option>
              ))}
            </select>
          </div>
          <textarea
            rows={3}
            placeholder="剧情摘要、因果推进或伏笔（可用 [[林烬]] [[青铜怀表]] 建立反链）"
            value={editing.summary}
            onChange={(e) => setEditing({ ...editing, summary: e.target.value })}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="secondary" onClick={() => setEditing(null)}>
              取消
            </button>
            <button type="button" className="primary" onClick={() => void saveBeat()}>
              保存节拍
            </button>
          </div>
        </div>
      )}

      {data && (
        <div style={{ overflowX: 'auto' }}>
          <table
            style={{
              width: '100%',
              borderCollapse: 'separate',
              borderSpacing: 6,
              minWidth: 680,
            }}
          >
            <thead>
              <tr>
                <th style={{ width: 130, textAlign: 'left', fontSize: 12 }}>剧情线泳道</th>
                {data.chapters.map((ch) => (
                  <th key={ch} style={{ minWidth: 180, textAlign: 'left', fontSize: 12 }}>
                    第 {ch} 章
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.tracks.map((track) => (
                <tr key={track.id}>
                  <td
                    style={{
                      verticalAlign: 'top',
                      padding: 10,
                      borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface-elevated)',
                      borderInlineStart: `4px solid ${track.color}`,
                      fontWeight: 600,
                      fontSize: 13,
                    }}
                  >
                    {track.name}
                  </td>
                  {data.chapters.map((ch) => {
                    const cellBeats = data.beats.filter(
                      (b) => b.trackId === track.id && b.chapterIndex === ch,
                    );
                    return (
                      <td
                        key={`${track.id}-${ch}`}
                        style={{
                          verticalAlign: 'top',
                          padding: 6,
                          borderRadius: 'var(--radius-sm)',
                          background: 'var(--surface-canvas)',
                          border: '1px dashed var(--border-subtle)',
                        }}
                      >
                        <div style={{ display: 'grid', gap: 6 }}>
                          {cellBeats.map((b: Beat) => (
                            <div
                              key={b.id}
                              style={{
                                padding: 8,
                                borderRadius: 'var(--radius-sm)',
                                background: 'var(--surface-elevated)',
                                borderTop: `3px solid ${track.color}`,
                                display: 'grid',
                                gap: 4,
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  gap: 4,
                                }}
                              >
                                <strong style={{ fontSize: 12 }}>{b.title}</strong>
                                <span className="pill" style={{ fontSize: 10 }}>
                                  ⚡{b.tension}
                                </span>
                              </div>
                              {b.summary && (
                                <p
                                  className="muted"
                                  style={{ margin: 0, fontSize: 11, lineHeight: 1.45 }}
                                >
                                  {b.summary}
                                </p>
                              )}
                              {b.links.length > 0 && (
                                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                  {b.links.map((lk) => (
                                    <button
                                      key={lk}
                                      type="button"
                                      className="secondary"
                                      style={{ padding: '1px 6px', fontSize: 10 }}
                                      onClick={() => setActiveBacklink(lk)}
                                    >
                                      [[{lk}]]
                                    </button>
                                  ))}
                                </div>
                              )}
                              {!readOnly && (
                                <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                                  <button
                                    type="button"
                                    className="secondary"
                                    style={{ padding: '2px 6px', fontSize: 11 }}
                                    onClick={() =>
                                      setEditing({
                                        id: b.id,
                                        trackId: b.trackId,
                                        trackName: b.trackName,
                                        trackColor: b.trackColor,
                                        chapterIndex: b.chapterIndex,
                                        title: b.title,
                                        summary: b.summary,
                                        tension: b.tension,
                                        status: b.status,
                                      })
                                    }
                                  >
                                    编辑
                                  </button>
                                  <ConfirmButton
                                    label="删除"
                                    confirmLabel="确认删除"
                                    className="secondary"
                                    onConfirm={() => void deleteBeat(b.id)}
                                  />
                                </div>
                              )}
                            </div>
                          ))}
                          {!readOnly && (
                            <button
                              type="button"
                              className="secondary"
                              style={{
                                padding: '3px 6px',
                                fontSize: 11,
                                opacity: 0.72,
                                borderStyle: 'dashed',
                              }}
                              onClick={() =>
                                setEditing({
                                  trackId: track.id,
                                  trackName: track.name,
                                  trackColor: track.color,
                                  chapterIndex: ch,
                                  title: '',
                                  summary: '',
                                  tension: 3,
                                  status: 'planned',
                                })
                              }
                            >
                              + 添加
                            </button>
                          )}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {backlinkKeys.length > 0 && (
        <div
          style={{
            padding: 12,
            borderRadius: 'var(--radius-md)',
            background: 'var(--surface-elevated)',
            border: '1px solid var(--border-subtle)',
            display: 'grid',
            gap: 8,
          }}
        >
          <strong style={{ fontSize: 13 }}>
            [[双链]] 反链索引（{backlinkKeys.length} 个词条）
          </strong>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {backlinkKeys.map((k) => (
              <button
                key={k}
                type="button"
                className={activeBacklink === k ? 'primary' : 'secondary'}
                style={{ padding: '3px 9px', fontSize: 12 }}
                onClick={() => setActiveBacklink(activeBacklink === k ? null : k)}
              >
                [[{k}]] ({data?.backlinks[k]?.length ?? 0})
              </button>
            ))}
          </div>
          {activeBacklink && (
            <div style={{ display: 'grid', gap: 6, marginTop: 4 }}>
              {selectedRefs.map((ref, idx) => (
                <div
                  key={`${ref.sourceId}-${idx}`}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--surface-canvas)',
                    fontSize: 12,
                  }}
                >
                  <span className="pill" style={{ fontSize: 10, marginInlineEnd: 6 }}>
                    {ref.sourceType === 'beat' ? '泳道节拍' : '世界书'}
                  </span>
                  <strong>{ref.sourceTitle}</strong>
                  {ref.snippet && (
                    <p className="muted" style={{ margin: '4px 0 0' }}>
                      {ref.snippet}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
