import { useEffect, useState } from 'react';
import type {
  LocalModelSettings,
  RemoteModelSettings,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

type Settings = RemoteModelSettings & { key: string };
const empty: Settings = { baseUrl: '', model: '', key: '', allowWork: false };

function OllamaSettings({ remoteActive }: { remoteActive: boolean }) {
  const [saved, setSaved] = useState<LocalModelSettings>();
  const [models, setModels] = useState<string[]>();
  const [model, setModel] = useState('');
  const [reviewModel, setReviewModel] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const dirty =
    !!saved && (model !== (saved.model ?? '') || reviewModel !== (saved.reviewModel ?? ''));

  useEffect(() => {
    let active = true;
    void workspace('model.localGet', {})
      .then((value) => {
        if (active) {
          setSaved(value);
          setModel(value.model ?? '');
          setReviewModel(value.reviewModel ?? '');
        }
      })
      .catch((cause: unknown) => {
        if (active) setError(explain(cause));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await action();
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  const options = [
    ...new Set([
      ...(models ?? []),
      ...[saved?.model, saved?.reviewModel].filter((name): name is string => !!name),
    ]),
  ];
  return (
    <section
      className="work-editor"
      aria-labelledby="ollama-settings-title"
      aria-busy={busy}
      data-unsaved-work={dirty || undefined}
    >
      <h2 id="ollama-settings-title">本地模型 · Ollama</h2>
      {saved && (
        <p>
          {remoteActive
            ? '当前会话使用远程配置。'
            : `当前选择：${saved.model ?? saved.startupModel ?? '未设置'}`}
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!saved || !dirty) return;
          void run(async () => {
            const value = await workspace('model.localSave', {
              expected: saved.version,
              model: model || null,
              reviewModel: reviewModel || null,
            });
            setSaved(value);
            setModel(value.model ?? '');
            setReviewModel(value.reviewModel ?? '');
            setStatus('本地模型设置已保存。');
          });
        }}
      >
        <fieldset className="work-editor" disabled={busy || !saved}>
          <legend>本机配置</legend>
          <label>
            模型{' '}
            <select value={model} onChange={(event) => setModel(event.currentTarget.value)}>
              <option value="">
                {saved?.startupModel ? `使用启动配置：${saved.startupModel}` : '未选择'}
              </option>
              {options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
          <label>
            复核模型{' '}
            <select
              value={reviewModel}
              onChange={(event) => setReviewModel(event.currentTarget.value)}
            >
              <option value="">使用主模型</option>
              {options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
          <div className="work-row">
            <button
              type="button"
              onClick={() =>
                void run(async () => {
                  setModels(undefined);
                  const result = await workspace('model.localDiscover', {});
                  setModels(result.models);
                  if (model && model !== saved?.model && !result.models.includes(model))
                    setModel(saved?.model ?? '');
                  if (
                    reviewModel &&
                    reviewModel !== saved?.reviewModel &&
                    !result.models.includes(reviewModel)
                  ) {
                    setReviewModel(saved?.reviewModel ?? '');
                  }
                })
              }
            >
              检测已安装模型
            </button>
            <button disabled={!dirty}>保存本地设置</button>
          </div>
        </fieldset>
      </form>
      {models?.length === 0 && <p role="status">Ollama 已连接，未检测到本地模型。</p>}
      {models && saved?.model && !models.includes(saved.model) && (
        <p role="status">已选模型未出现在本地列表中。</p>
      )}
      {models && saved?.reviewModel && !models.includes(saved.reviewModel) && (
        <p role="status">已选复核模型未出现在本地列表中。</p>
      )}
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
    </section>
  );
}

export function ModelSettings() {
  const [form, setForm] = useState(empty);
  const [saved, setSaved] = useState<RemoteModelSettings | null>(null);
  const [local, setLocal] = useState<RemoteModelSettings | null>(null);
  const [localError, setLocalError] = useState('');
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(true);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const edited =
    form.baseUrl !== (saved?.baseUrl ?? '') ||
    form.model !== (saved?.model ?? '') ||
    form.allowWork !== (saved?.allowWork ?? false) ||
    (form.tokenLimitField ?? 'max_completion_tokens') !==
      (saved?.tokenLimitField ?? 'max_completion_tokens') ||
    (form.jsonMode ?? true) !== (saved?.jsonMode ?? true) ||
    (form.reviewModel ?? '') !== (saved?.reviewModel ?? '') ||
    Boolean(form.key);

  useEffect(() => {
    let active = true;
    const current = workspace('model.get', {})
      .then((value) => {
        if (!active) return;
        setSaved(value);
        setForm(value ? { ...value, key: '' } : empty);
      })
      .catch((cause: unknown) => {
        if (active) setError(explain(cause));
      });
    const stored = workspace('model.saved', {})
      .then((value) => {
        if (active) setLocal(value);
      })
      .catch(() => {
        if (active) setLocalError('无法读取本机保存的连接。');
      });
    void Promise.all([current, stored]).finally(() => {
      if (active) setBusy(false);
    });
    return () => {
      active = false;
    };
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await action();
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  function testConnection(review = false) {
    if (!window.confirm('向配置的服务发送一条固定测试请求？不会发送作品内容，但服务商可能计费。'))
      return;
    void run(async () => {
      const result = await workspace('model.test', { confirmed: true, review });
      setStatus(`连接测试通过：${result.model}`);
    });
  }

  return (
    <>
      <OllamaSettings remoteActive={saved !== null} />
      <section aria-labelledby="model-settings-title" className="work-editor">
        <h2 id="model-settings-title">远程模型</h2>
        <p>
          {saved
            ? `当前会话：${saved.model}（${saved.allowWork ? '已授权处理作品内容' : '仅允许连接测试'}）`
            : '未配置远程模型。'}
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const { baseUrl, model, key, allowWork, tokenLimitField, jsonMode, reviewModel } = form;
            void run(async () => {
              const input = {
                baseUrl: baseUrl.trim().replace(/\/+$/, ''),
                model: model.trim(),
                allowWork,
                ...(tokenLimitField === 'max_tokens' ? { tokenLimitField } : {}),
                ...(jsonMode === false ? { jsonMode } : {}),
                ...(reviewModel?.trim() ? { reviewModel: reviewModel.trim() } : {}),
              };
              await workspace('model.set', { ...input, key: key.trim(), remember });
              if (remember) {
                setLocal({ ...input, allowWork: false });
                setLocalError('');
              }
              setSaved(input);
              setForm({ ...input, key: '' });
              setRemember(false);
              setStatus(remember ? '已加密保存并应用到当前会话。' : '连接设置已应用到当前会话。');
            });
          }}
        >
          <fieldset className="work-editor" disabled={busy}>
            <legend>兼容 Chat Completions 的连接</legend>
            <label>
              API 基础地址{' '}
              <input
                type="url"
                placeholder="https://provider.example/v1"
                required
                maxLength={512}
                value={form.baseUrl}
                onChange={(event) => setForm({ ...form, baseUrl: event.target.value })}
              />
            </label>
            <label>
              模型名{' '}
              <input
                required
                maxLength={128}
                value={form.model}
                onChange={(event) => setForm({ ...form, model: event.target.value })}
              />
            </label>
            <label>
              API Key{' '}
              <input
                type="password"
                autoComplete="off"
                required
                maxLength={2048}
                value={form.key}
                onChange={(event) => setForm({ ...form, key: event.target.value })}
              />
            </label>
            <label>
              复核模型（可选）{' '}
              <input
                maxLength={128}
                value={form.reviewModel ?? ''}
                placeholder="使用主模型"
                onChange={(event) => setForm({ ...form, reviewModel: event.target.value })}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={form.allowWork}
                onChange={(event) => setForm({ ...form, allowWork: event.target.checked })}
              />{' '}
              允许主动发起的模型任务向此服务发送所需作品内容
            </label>
            <p>
              未勾选时仅允许执行「测试连接」，写作、审阅与创意分析会返回未授权提示。若使用带思考过程的推理模型，其思考内容会占用输出上限额度；如遇输出截断，建议换用非推理模型或输出上限更高的模型。
            </p>
            <details>
              <summary>兼容设置</summary>
              <label>
                输出上限字段{' '}
                <select
                  value={form.tokenLimitField ?? 'max_completion_tokens'}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      tokenLimitField: event.currentTarget
                        .value as RemoteModelSettings['tokenLimitField'],
                    })
                  }
                >
                  <option value="max_completion_tokens">max_completion_tokens（默认）</option>
                  <option value="max_tokens">max_tokens</option>
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={form.jsonMode ?? true}
                  onChange={(event) => setForm({ ...form, jsonMode: event.currentTarget.checked })}
                />{' '}
                向服务请求 JSON 模式
              </label>
              <p>
                推荐参数：标准 OpenAI 及新版兼容接口使用默认的 <code>max_completion_tokens</code>{' '}
                并开启 JSON 模式；部分旧版接口或中转服务不支持上述字段时，可改为{' '}
                <code>max_tokens</code> 或取消勾选 JSON 模式（关闭后仍会严格校验 JSON
                结构与原文精确引用）。
              </p>
            </details>
            <label>
              <input
                type="checkbox"
                checked={remember}
                onChange={(event) => setRemember(event.currentTarget.checked)}
              />{' '}
              加密保存到此电脑
            </label>
            <button disabled={!form.key.trim()}>
              {remember ? '保存并应用' : '应用到当前会话'}
            </button>
          </fieldset>
        </form>
        <div className="work-row">
          <button disabled={busy || !saved || edited} onClick={() => testConnection()}>
            测试连接
          </button>
          {saved?.reviewModel && (
            <button type="button" disabled={busy || edited} onClick={() => testConnection(true)}>
              测试复核模型
            </button>
          )}
          <button
            disabled={busy || !saved}
            onClick={() =>
              void run(async () => {
                await workspace('model.clear', {});
                setSaved(null);
                setForm(empty);
                setStatus('已移除当前会话的远程连接。');
              })
            }
          >
            移除远程连接
          </button>
        </div>
        {(local || localError) && (
          <section aria-label="本机保存的连接" className="work-editor">
            <h3>本机保存的连接</h3>
            {localError && <p role="alert">{localError}</p>}
            {local && (
              <>
                <p>
                  {local.model} · {local.baseUrl}
                  {local.reviewModel && ` · 复核 ${local.reviewModel}`}
                </p>
                <div className="work-row">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (edited && !window.confirm('放弃未应用的模型设置？')) return;
                      void run(async () => {
                        const active = await workspace('model.activate', { allowWork: false });
                        setSaved(active);
                        setForm({ ...active, key: '' });
                        setRemember(false);
                        setStatus('已启用保存的连接，仅允许连接测试。');
                      });
                    }}
                  >
                    启用，仅测试
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (
                        !window.confirm(
                          '在当前会话启用此连接，并允许主动发起的模型任务向它发送所需作品内容？',
                        )
                      )
                        return;
                      void run(async () => {
                        const active = await workspace('model.activate', { allowWork: true });
                        setSaved(active);
                        setForm({ ...active, key: '' });
                        setRemember(false);
                        setStatus('已启用保存的连接，允许此会话处理作品内容。');
                      });
                    }}
                  >
                    启用并授权
                  </button>
                </div>
              </>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!window.confirm('删除本机保存的连接凭据？')) return;
                void run(async () => {
                  await workspace('model.forget', {});
                  setLocal(null);
                  setLocalError('');
                  const active = await workspace('model.get', {});
                  setSaved(active);
                  if (!edited) setForm(active ? { ...active, key: '' } : empty);
                  setStatus('已删除本机保存的连接。');
                });
              }}
            >
              删除保存的连接
            </button>
          </section>
        )}
        {busy && <p role="status">正在处理模型设置…</p>}
        {status && <p role="status">{status}</p>}
        {error && <p role="alert">{error}</p>}
      </section>
    </>
  );
}
