import { useEffect, useMemo, useState } from 'react';
import type { DesktopOperations } from '../../../packages/shared-types/desktop-workspace';
import { ConfirmButton } from './ui/ConfirmPopover';
import { Bot, Check, Plus, RotateCcw, Search, Sparkles, X } from './ui/icons';
import { useToast } from './ui/ToastProvider';
import { explain, workspace } from './workspace-api';

type Channel = DesktopOperations['model.channelList'][1]['channels'][number];
type Preset = DesktopOperations['model.presets'][1]['presets'][number];
type CacheTemplate = DesktopOperations['model.presets'][1]['cacheTemplates'][number];
type ProviderType = Channel['providerType'];
type RoutingMap = DesktopOperations['model.channelList'][1]['routing'];
type RoutingRole = DesktopOperations['model.routingSave'][0]['role'];

type DraftChannel = {
  id?: string;
  name: string;
  providerType: ProviderType;
  baseUrl: string;
  key: string;
  hasKey: boolean;
  enabled: boolean;
  allowWork: boolean;
  allowLanHttp: boolean;
  cacheTemplate: string;
  tokenLimitField: 'max_completion_tokens' | 'max_tokens';
  jsonMode: boolean;
  models: string[];
  defaultModel: string;
};

const ROUTING_ROLES: { id: RoutingRole; label: string; hint: string }[] = [
  { id: 'writer', label: '主写作模型', hint: '章节正文生成、扩写与润色' },
  { id: 'reviewer', label: '审校与一致性', hint: '连续性检查、风格审计与伏笔核验' },
  { id: 'chat', label: '多轮对话工作台', hint: '长对话协作与工具调用' },
  { id: 'advisor', label: '私密创作顾问', hint: '旁路脑暴、剧情推演' },
  {
    id: 'summarizer',
    label: '压缩与记忆摘要',
    hint: '长对话动态压缩与章节摘要（建议高速低价模型）',
  },
  { id: 'embedding', label: '知识库向量模型', hint: '文档 RAG 与记忆语义检索' },
];

const emptyDraft = (): DraftChannel => ({
  name: '新建渠道',
  providerType: 'openai_compatible',
  baseUrl: 'https://api.deepseek.com/v1',
  key: '',
  hasKey: false,
  enabled: true,
  allowWork: true,
  allowLanHttp: false,
  cacheTemplate: 'auto',
  tokenLimitField: 'max_completion_tokens',
  jsonMode: true,
  models: [],
  defaultModel: '',
});

function fromChannel(ch: Channel): DraftChannel {
  return {
    id: ch.id,
    name: ch.name,
    providerType: ch.providerType,
    baseUrl: ch.baseUrl,
    key: '',
    hasKey: ch.hasKey,
    enabled: ch.enabled,
    allowWork: ch.allowWork,
    allowLanHttp: ch.allowLanHttp,
    cacheTemplate: ch.cacheTemplate,
    tokenLimitField: ch.tokenLimitField,
    jsonMode: ch.jsonMode,
    models: [...ch.models],
    defaultModel: ch.defaultModel,
  };
}

export function ModelSettings() {
  const toast = useToast();
  const [presets, setPresets] = useState<Preset[]>([]);
  const [cacheTemplates, setCacheTemplates] = useState<CacheTemplate[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [routing, setRouting] = useState<RoutingMap>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftChannel>(emptyDraft);
  const [showPresets, setShowPresets] = useState(false);

  const [fetchedModels, setFetchedModels] = useState<string[] | null>(null);
  const [modelFilter, setModelFilter] = useState('');
  const [manualModel, setManualModel] = useState('');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string>('');
  const [error, setError] = useState('');

  async function loadAll() {
    setLoading(true);
    setError('');
    try {
      const [presetData, listData] = await Promise.all([
        workspace('model.presets', {}),
        workspace('model.channelList', {}),
      ]);
      setPresets(presetData.presets);
      setCacheTemplates(presetData.cacheTemplates);
      setChannels(listData.channels);
      setRouting(listData.routing);
      if (listData.channels.length > 0) {
        const first = listData.channels[0];
        setSelectedId(first.id);
        setDraft(fromChannel(first));
      } else {
        setShowPresets(true);
      }
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  function startFromPreset(preset: Preset) {
    setSelectedId(null);
    setFetchedModels(null);
    setTestResult('');
    setError('');
    setShowPresets(false);
    setDraft({
      name: preset.name,
      providerType: preset.providerType,
      baseUrl: preset.baseUrl,
      key: '',
      hasKey: false,
      enabled: true,
      allowWork: true,
      allowLanHttp: preset.providerType === 'ollama' || preset.id === 'lmstudio',
      cacheTemplate: preset.cacheTemplate,
      tokenLimitField: 'max_completion_tokens',
      jsonMode: true,
      models: [...preset.defaultModels],
      defaultModel: preset.defaultModels[0] ?? '',
    });
  }

  function selectChannel(ch: Channel) {
    setSelectedId(ch.id);
    setDraft(fromChannel(ch));
    setFetchedModels(null);
    setTestResult('');
    setError('');
    setShowPresets(false);
  }

  async function saveChannel() {
    if (!draft.name.trim() || !draft.baseUrl.trim()) {
      setError('请填写渠道名称与 API 基础地址。');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const saved = await workspace('model.channelSave', {
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name.trim(),
        providerType: draft.providerType,
        baseUrl: draft.baseUrl.trim(),
        ...(draft.key.trim() ? { key: draft.key.trim() } : {}),
        enabled: draft.enabled,
        allowWork: draft.allowWork,
        allowLanHttp: draft.allowLanHttp,
        cacheTemplate: draft.cacheTemplate,
        tokenLimitField: draft.tokenLimitField,
        jsonMode: draft.jsonMode,
        models: draft.models,
        defaultModel: draft.defaultModel || draft.models[0] || '',
      });
      setChannels((prev) => {
        const idx = prev.findIndex((c) => c.id === saved.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = saved;
          return next;
        }
        return [saved, ...prev];
      });
      setSelectedId(saved.id);
      setDraft(fromChannel(saved));
      // Auto-bind writer role on first saved channel with a model for zero-friction start
      if (!routing.writer && saved.enabled && saved.allowWork && saved.defaultModel) {
        const nextRouting = await workspace('model.routingSave', {
          role: 'writer',
          channelId: saved.id,
          model: saved.defaultModel,
        });
        setRouting(nextRouting);
      }
      toast.push(`已保存渠道「${saved.name}」`, { tone: 'success' });
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setSaving(false);
    }
  }

  async function deleteChannel(id: string) {
    setSaving(true);
    setError('');
    try {
      await workspace('model.channelDelete', { id });
      const remaining = channels.filter((c) => c.id !== id);
      setChannels(remaining);
      const nextRouting = { ...routing };
      for (const [role, entry] of Object.entries(nextRouting)) {
        if (entry.channelId === id) delete nextRouting[role];
      }
      setRouting(nextRouting);
      if (remaining.length > 0) {
        selectChannel(remaining[0]);
      } else {
        setSelectedId(null);
        setDraft(emptyDraft());
        setShowPresets(true);
      }
      toast.push('已删除模型渠道', { tone: 'info' });
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setSaving(false);
    }
  }

  async function fetchRemoteModels() {
    if (!draft.baseUrl.trim()) {
      setError('请先填写 API 基础地址再拉取模型列表。');
      return;
    }
    setFetching(true);
    setError('');
    try {
      const { models } = await workspace('model.fetchModels', {
        ...(draft.id ? { channelId: draft.id } : {}),
        providerType: draft.providerType,
        baseUrl: draft.baseUrl.trim(),
        ...(draft.key.trim() ? { key: draft.key.trim() } : {}),
        allowLanHttp: draft.allowLanHttp,
      });
      setFetchedModels(models);
      setModelFilter('');
      toast.push(`成功拉取 ${models.length} 个可用模型`, { tone: 'success' });
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setFetching(false);
    }
  }

  async function testChannel() {
    const targetModel = draft.defaultModel || draft.models[0];
    if (!draft.baseUrl.trim() || !targetModel) {
      setError('请先填写 API 地址并至少选择一个模型。');
      return;
    }
    setTesting(true);
    setTestResult('');
    setError('');
    try {
      const res = await workspace('model.channelTest', {
        ...(draft.id ? { channelId: draft.id } : {}),
        providerType: draft.providerType,
        baseUrl: draft.baseUrl.trim(),
        ...(draft.key.trim() ? { key: draft.key.trim() } : {}),
        model: targetModel,
        allowLanHttp: draft.allowLanHttp,
        cacheTemplate: draft.cacheTemplate,
        tokenLimitField: draft.tokenLimitField,
        jsonMode: draft.jsonMode,
      });
      const summary = `连通成功 · ${res.model} · ${res.latencyMs}ms · 缓存模板: ${res.cacheTemplate}`;
      setTestResult(summary);
      toast.push(summary, { tone: 'success' });
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setTesting(false);
    }
  }

  function toggleModel(modelId: string) {
    setDraft((prev) => {
      const exists = prev.models.includes(modelId);
      const nextModels = exists
        ? prev.models.filter((m) => m !== modelId)
        : [...prev.models, modelId];
      const nextDefault =
        prev.defaultModel && nextModels.includes(prev.defaultModel)
          ? prev.defaultModel
          : (nextModels[0] ?? '');
      return { ...prev, models: nextModels, defaultModel: nextDefault };
    });
  }

  function addManualModel() {
    const clean = manualModel.trim();
    if (!clean) return;
    if (!draft.models.includes(clean)) {
      setDraft((prev) => ({
        ...prev,
        models: [...prev.models, clean],
        defaultModel: prev.defaultModel || clean,
      }));
    }
    setManualModel('');
  }

  async function updateRouting(role: RoutingRole, combinedValue: string) {
    try {
      if (!combinedValue) {
        const next = await workspace('model.routingSave', { role, channelId: null, model: null });
        setRouting(next);
        toast.push('已清除该角色路由', { tone: 'info' });
        return;
      }
      const sep = combinedValue.indexOf('::');
      const channelId = combinedValue.slice(0, sep);
      const model = combinedValue.slice(sep + 2);
      const next = await workspace('model.routingSave', { role, channelId, model });
      setRouting(next);
      toast.push(`已更新角色模型：${model}`, { tone: 'success' });
    } catch (cause) {
      setError(explain(cause));
    }
  }

  const filteredFetched = useMemo(() => {
    if (!fetchedModels) return [];
    const q = modelFilter.trim().toLowerCase();
    return q ? fetchedModels.filter((m) => m.toLowerCase().includes(q)) : fetchedModels;
  }, [fetchedModels, modelFilter]);

  const activeCacheDesc = cacheTemplates.find((t) => t.id === draft.cacheTemplate)?.desc;
  const enabledChannels = channels.filter((c) => c.enabled && c.models.length > 0);

  return (
    <div className="channel-studio-root">
      <div className="channel-studio-grid">
        {/* Left: Channel Sidebar */}
        <aside className="channel-sidebar-card" aria-label="模型渠道列表">
          <div className="channel-sidebar-head">
            <div>
              <h3>模型渠道</h3>
              <span className="work-note">{channels.length} 个已配置</span>
            </div>
            <button
              type="button"
              className="swiss-btn is-primary"
              onClick={() => setShowPresets((v) => !v)}
            >
              <Plus size={14} strokeWidth={1.8} aria-hidden="true" />
              <span>新增</span>
            </button>
          </div>

          {showPresets && (
            <div className="preset-picker-panel" aria-label="选择厂商预设">
              <div className="work-note" style={{ marginBottom: 8 }}>
                选择主流服务商快速建渠道：
              </div>
              <div className="preset-chip-grid">
                {presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="preset-chip"
                    onClick={() => startFromPreset(p)}
                  >
                    <span>{p.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="channel-list">
            {loading ? (
              <p className="work-note">正在读取渠道配置…</p>
            ) : channels.length === 0 ? (
              <p className="work-note">尚未配置渠道，请在上方选择一个服务商预设开始。</p>
            ) : (
              channels.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  className={`channel-list-item${selectedId === ch.id ? ' is-selected' : ''}`}
                  onClick={() => selectChannel(ch)}
                >
                  <span className={`status-dot${ch.enabled ? ' is-on' : ''}`} aria-hidden="true" />
                  <div className="channel-list-meta">
                    <strong>{ch.name}</strong>
                    <span>
                      {ch.providerType} · {ch.models.length} 模型
                    </span>
                  </div>
                </button>
              ))
            )}
          </div>
        </aside>

        {/* Right: Channel Editor */}
        <section className="channel-editor-card" aria-label="渠道详细配置">
          <header className="channel-editor-head">
            <div>
              <h2>{draft.id ? draft.name : '新建模型渠道'}</h2>
              <p className="work-note">
                密钥使用本机 DPAPI 加密托管；修改模型或缓存模板无需重填 API Key，重启自动生效。
              </p>
            </div>
            <div className="channel-toggle-row">
              <label className="switch-pill">
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                />
                <span>启用渠道</span>
              </label>
              <label className="switch-pill">
                <input
                  type="checkbox"
                  checked={draft.allowWork}
                  onChange={(e) => setDraft({ ...draft, allowWork: e.target.checked })}
                />
                <span>授权处理作品</span>
              </label>
            </div>
          </header>

          {error && <p role="alert">{error}</p>}
          {testResult && (
            <div className="channel-test-banner" role="status">
              <Check size={14} strokeWidth={2} aria-hidden="true" />
              <span>{testResult}</span>
            </div>
          )}

          <div className="channel-form-grid">
            <label className="channel-field">
              <span>渠道名称</span>
              <input
                value={draft.name}
                maxLength={120}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="例如：DeepSeek 官方 / OpenRouter"
              />
            </label>

            <label className="channel-field">
              <span>协议类型</span>
              <select
                value={draft.providerType}
                onChange={(e) =>
                  setDraft({ ...draft, providerType: e.target.value as ProviderType })
                }
              >
                <option value="openai_compatible">
                  OpenAI 兼容（DeepSeek / 中转 / LM Studio）
                </option>
                <option value="anthropic">Anthropic 原生（Claude Messages）</option>
                <option value="gemini">Google Gemini 原生</option>
                <option value="ollama">Ollama 本地 / 局域网</option>
              </select>
            </label>

            <label className="channel-field is-wide">
              <span>API 基础地址（尾随 # 可禁用自动路径拼接）</span>
              <input
                type="url"
                value={draft.baseUrl}
                maxLength={512}
                onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                placeholder="https://api.deepseek.com/v1"
              />
            </label>

            {draft.providerType !== 'ollama' && (
              <label className="channel-field is-wide">
                <span>
                  API Key{' '}
                  {draft.hasKey && (
                    <em className="key-saved-badge">已加密保存（留空保留原密钥）</em>
                  )}
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  value={draft.key}
                  maxLength={2048}
                  onChange={(e) => setDraft({ ...draft, key: e.target.value })}
                  placeholder={draft.hasKey ? '••••••••••••••••（如需更换请重新输入）' : 'sk-...'}
                />
              </label>
            )}

            <label className="channel-field is-wide">
              <span>Prompt Caching 缓存读写模板（按厂商官方文档）</span>
              <select
                value={draft.cacheTemplate}
                onChange={(e) => setDraft({ ...draft, cacheTemplate: e.target.value })}
              >
                {cacheTemplates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.label}
                  </option>
                ))}
              </select>
              {activeCacheDesc && <small className="work-note">{activeCacheDesc}</small>}
            </label>

            <label className="channel-field">
              <span>输出上限字段</span>
              <select
                value={draft.tokenLimitField}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    tokenLimitField: e.target.value as 'max_completion_tokens' | 'max_tokens',
                  })
                }
              >
                <option value="max_completion_tokens">max_completion_tokens（推荐）</option>
                <option value="max_tokens">max_tokens（旧版兼容）</option>
              </select>
            </label>

            <div className="channel-inline-switches">
              <label className="switch-pill">
                <input
                  type="checkbox"
                  checked={draft.jsonMode}
                  onChange={(e) => setDraft({ ...draft, jsonMode: e.target.checked })}
                />
                <span>请求 JSON 模式</span>
              </label>
              <label className="switch-pill">
                <input
                  type="checkbox"
                  checked={draft.allowLanHttp}
                  onChange={(e) => setDraft({ ...draft, allowLanHttp: e.target.checked })}
                />
                <span>允许局域网 HTTP</span>
              </label>
            </div>
          </div>

          {/* Model Management */}
          <div className="channel-models-section">
            <div className="channel-models-head">
              <div>
                <h4>已启用模型（{draft.models.length}）</h4>
                <span className="work-note">点击芯片可设为默认模型</span>
              </div>
              <button
                type="button"
                className="swiss-btn"
                disabled={fetching}
                onClick={() => void fetchRemoteModels()}
              >
                <RotateCcw size={13} strokeWidth={1.7} aria-hidden="true" />
                <span>{fetching ? '正在拉取…' : '自动拉取模型列表'}</span>
              </button>
            </div>

            <div className="model-chip-list">
              {draft.models.map((m) => (
                <span
                  key={m}
                  className={`model-chip${draft.defaultModel === m ? ' is-default' : ''}`}
                >
                  <button
                    type="button"
                    className="model-chip-select"
                    onClick={() => setDraft({ ...draft, defaultModel: m })}
                    title="设为默认模型"
                  >
                    <Bot size={12} strokeWidth={1.7} aria-hidden="true" />
                    <span>{m}</span>
                  </button>
                  <button
                    type="button"
                    className="model-chip-remove"
                    aria-label={`移除 ${m}`}
                    onClick={() => toggleModel(m)}
                  >
                    <X size={11} strokeWidth={2} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>

            <div className="manual-model-row">
              <input
                value={manualModel}
                onChange={(e) => setManualModel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addManualModel();
                  }
                }}
                placeholder="手动补充模型 ID（例如 deepseek-chat）后回车"
              />
              <button type="button" className="swiss-btn" onClick={addManualModel}>
                添加
              </button>
            </div>

            {fetchedModels && (
              <div className="fetched-models-drawer" aria-label="拉取到的模型列表">
                <div className="fetched-models-bar">
                  <Search size={13} strokeWidth={1.7} aria-hidden="true" />
                  <input
                    value={modelFilter}
                    onChange={(e) => setModelFilter(e.target.value)}
                    placeholder={`搜索 ${fetchedModels.length} 个拉取到的模型…`}
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="收起模型列表"
                    onClick={() => setFetchedModels(null)}
                  >
                    <X size={13} strokeWidth={1.8} aria-hidden="true" />
                  </button>
                </div>
                <div className="fetched-models-scroll">
                  {filteredFetched.slice(0, 120).map((m) => {
                    const active = draft.models.includes(m);
                    return (
                      <button
                        key={m}
                        type="button"
                        className={`fetched-model-row${active ? ' is-added' : ''}`}
                        onClick={() => toggleModel(m)}
                      >
                        <span>{m}</span>
                        <span>{active ? '已启用 ✓' : '+ 添加'}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <footer className="channel-editor-actions">
            <button
              type="button"
              className="swiss-btn"
              disabled={testing || saving}
              onClick={() => void testChannel()}
            >
              <Sparkles size={13} strokeWidth={1.7} aria-hidden="true" />
              <span>{testing ? '测试中…' : '立即测试连接'}</span>
            </button>
            <button
              type="button"
              className="swiss-btn is-primary"
              disabled={saving}
              onClick={() => void saveChannel()}
            >
              <span>{saving ? '保存中…' : '保存渠道配置'}</span>
            </button>
            {draft.id && (
              <ConfirmButton
                label="删除渠道"
                confirmLabel="确认删除"
                danger
                disabled={saving}
                onConfirm={() => void deleteChannel(draft.id!)}
              />
            )}
          </footer>
        </section>
      </div>

      {/* Bottom: Role-based Model Routing */}
      <section className="routing-matrix-card" aria-label="按创作角色路由模型">
        <div className="channel-editor-head" style={{ marginBottom: 12 }}>
          <div>
            <h3>按创作角色分配模型路由</h3>
            <p className="work-note">
              可为写作、审校、对话、压缩摘要与向量检索分别绑定不同渠道的不同模型，即时持久生效。
            </p>
          </div>
        </div>
        <div className="routing-grid">
          {ROUTING_ROLES.map((role) => {
            const current = routing[role.id];
            const val = current ? `${current.channelId}::${current.model}` : '';
            return (
              <label key={role.id} className="routing-item">
                <div>
                  <strong>{role.label}</strong>
                  <small className="work-note">{role.hint}</small>
                </div>
                <select value={val} onChange={(e) => void updateRouting(role.id, e.target.value)}>
                  <option value="">未指定（跟随主写作模型或本地回退）</option>
                  {enabledChannels.map((ch) => (
                    <optgroup key={ch.id} label={`${ch.name} (${ch.providerType})`}>
                      {ch.models.map((m) => (
                        <option key={`${ch.id}::${m}`} value={`${ch.id}::${m}`}>
                          {ch.name} / {m}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            );
          })}
        </div>
      </section>
    </div>
  );
}
