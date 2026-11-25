import { useMemo, useState } from 'react';
import { explain, workspace } from './workspace-api';
import {
  MAX_IMPORT_FILE_BYTES,
  splitManuscriptChapters,
  type SplitRule,
} from './manuscript-import';

type Scope = { projectId: string; branchId: string };

export function ManuscriptImport({
  scope,
  readOnly,
  onImported,
}: {
  scope: Scope;
  readOnly: boolean;
  onImported?: () => void;
}) {
  const [fileName, setFileName] = useState('');
  const [rawText, setRawText] = useState('');
  const [rule, setRule] = useState<SplitRule>('auto');
  const [startOrder, setStartOrder] = useState(1);
  const [titleOverrides, setTitleOverrides] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  const parsed = useMemo(() => {
    if (!rawText) return { chapters: [], parseError: '' };
    try {
      const stem = fileName.replace(/\.[^.]+$/, '') || '导入章节';
      const list = splitManuscriptChapters(rawText, { rule, startOrder, fallbackTitle: stem });
      return {
        chapters: list.map((item, idx) => ({
          ...item,
          title: titleOverrides[idx] ?? item.title,
        })),
        parseError: '',
      };
    } catch (cause) {
      return {
        chapters: [],
        parseError: cause instanceof Error ? cause.message : '拆章解析失败。',
      };
    }
  }, [rawText, fileName, rule, startOrder, titleOverrides]);

  const hasOversized = parsed.chapters.some((item) => item.oversized);
  const hasEmptyTitle = parsed.chapters.some((item) => !item.title.trim());

  async function importAll() {
    if (readOnly || busy || !parsed.chapters.length || hasOversized || hasEmptyTitle) return;
    if (
      !window.confirm(
        `确认将预览的 ${parsed.chapters.length} 章导入为当前分支的章节草稿？\n（仅普通写入，不会自动提交到正史 Canon）`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError('');
    setStatus('');
    let imported = 0;
    try {
      for (let i = 0; i < parsed.chapters.length; i++) {
        const chapter = parsed.chapters[i];
        setProgress(`正在导入第 ${i + 1} / ${parsed.chapters.length} 章：${chapter.title}`);
        const savedRecord = await workspace('story.save', {
          ...scope,
          id: null,
          expected: 0,
          commandId: crypto.randomUUID(),
          draft: {
            kind: 'chapter',
            title: chapter.title.trim(),
            notes: `自存稿文件「${fileName}」批量导入`,
            order: chapter.order,
            references: {},
          },
        });
        await workspace('story.manuscriptSave', {
          ...scope,
          id: savedRecord.id,
          version: savedRecord.version,
          expected: 0,
          content: chapter.content,
        });
        imported += 1;
      }
      setRawText('');
      setFileName('');
      setTitleOverrides({});
      setStatus(`已成功导入 ${imported} 章草稿到当前分支（未自动写入正史）。`);
      onImported?.();
    } catch (cause) {
      setError(`已导入 ${imported} 章，随后发生错误：${explain(cause)}`);
    } finally {
      setProgress('');
      setBusy(false);
    }
  }

  if (readOnly) return null;

  return (
    <details className="story-history" aria-label="批量导入长篇存稿">
      <summary>批量导入存稿并自动拆章（Markdown / TXT）</summary>
      <p className="workbench-editor-footer">
        选择本地 UTF-8
        长篇稿件，预览拆章结果并确认后，批量写入当前分支的章节草稿（普通写入，不会自动进入正史
        Canon）。
      </p>
      <div className="work-row">
        <label>
          选择稿件文件{' '}
          <input
            type="file"
            accept=".md,.markdown,.txt,text/markdown,text/plain"
            disabled={busy}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (!file) return;
              setError('');
              setStatus('');
              setTitleOverrides({});
              if (!/\.(?:md|markdown|txt)$/i.test(file.name) || file.size > MAX_IMPORT_FILE_BYTES) {
                setError('请选择不超过 4 MiB 的 UTF-8 Markdown 或 TXT 文件。');
                return;
              }
              void file
                .arrayBuffer()
                .then((buffer) => {
                  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
                  setFileName(file.name);
                  setRawText(decoded);
                })
                .catch(() => setError('无法以 UTF-8 解码该文件，请先转换为 UTF-8 编码。'));
            }}
          />
        </label>
        <label>
          拆章规则{' '}
          <select
            value={rule}
            disabled={busy}
            onChange={(event) => {
              setRule(event.currentTarget.value as SplitRule);
              setTitleOverrides({});
            }}
          >
            <option value="auto">自动识别（Markdown / 第X章 / Chapter）</option>
            <option value="markdown">仅 Markdown 标题（# / ## / ###）</option>
            <option value="cn_chapter">仅中文章节标题（第X章/节/回）</option>
            <option value="single">整篇作为单章导入</option>
          </select>
        </label>
        <label>
          起始章节序号{' '}
          <input
            type="number"
            min={0}
            max={100000}
            step={1}
            disabled={busy}
            value={Number.isNaN(startOrder) ? '' : startOrder}
            onChange={(event) => setStartOrder(Math.max(0, event.currentTarget.valueAsNumber || 0))}
          />
        </label>
      </div>

      {parsed.parseError && <p role="alert">{parsed.parseError}</p>}
      {error && <p role="alert">{error}</p>}
      {progress && <p role="status">{progress}</p>}
      {status && <p role="status">{status}</p>}

      {parsed.chapters.length > 0 && (
        <div className="story-history">
          <div className="work-row">
            <span className="workbench-pill">
              文件：{fileName} · 预计拆分为 {parsed.chapters.length} 章
            </span>
            {hasOversized && (
              <span className="workbench-pill warn">
                存在单章超过 256 KiB 上限，请先拆分后再导入
              </span>
            )}
          </div>
          <ul className="workbench-context-list">
            {parsed.chapters.map((chapter, index) => (
              <li key={index} className="story-history">
                <div className="work-row">
                  <span className="workbench-pill">序号 {chapter.order}</span>
                  <input
                    aria-label={`第 ${index + 1} 章标题`}
                    maxLength={120}
                    disabled={busy}
                    value={chapter.title}
                    onChange={(event) =>
                      setTitleOverrides((prev) => ({ ...prev, [index]: event.currentTarget.value }))
                    }
                  />
                  <small>
                    {chapter.chars} 字 · {(chapter.bytes / 1024).toFixed(1)} KiB
                    {chapter.oversized ? '（超限）' : ''}
                  </small>
                </div>
                <p className="workbench-arc-note">
                  {chapter.content.slice(0, 120)}
                  {chapter.content.length > 120 ? '…' : ''}
                </p>
              </li>
            ))}
          </ul>
          <div className="work-row">
            <button
              type="button"
              disabled={busy || hasOversized || hasEmptyTitle}
              onClick={() => void importAll()}
            >
              确认批量导入 {parsed.chapters.length} 章草稿
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setRawText('');
                setFileName('');
                setTitleOverrides({});
              }}
            >
              清空预览
            </button>
          </div>
        </div>
      )}
    </details>
  );
}
