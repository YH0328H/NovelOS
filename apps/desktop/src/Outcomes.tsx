import { useEffect, useState } from 'react';
import type {
  AnalysisSummary,
  ChapterAnalysisSummary,
  SavedAnalysis,
} from '../../../packages/shared-types/desktop-workspace';
import { OutcomeArchiveError } from './outcome-archive';
import { SpecialistCitations } from './SpecialistCitations';
import { SpecialistStorySources } from './SpecialistStorySources';
import { EvaluationDetails } from './SpecialistEvaluation';
import { SkillSource } from './SkillSource';
import { workflowLabel } from './WorkflowRuns';
import { explain, workspace } from './workspace-api';
import {
  exportAnalysisLibrary,
  exportAppliedCanon,
  exportBookCollection,
  exportChapterAnalysis,
  exportChapterAnalysisLibrary,
  exportManuscript,
  exportResearch,
  exportSavedAnalysis,
  exportStoryBible,
} from './workspace-export';
import { ManuscriptImport } from './ManuscriptImport';
import {
  buildEpub3Bytes,
  buildStandardDocxBytes,
  buildWebNovelTxtZip,
  type PublishChapter,
  type WebNovelValidation,
} from './publishing-export';
import { BookOpen, Download, FileOutput, Lock } from './ui/icons';
import { fileStem } from './workspace-export';

type Scope = Parameters<typeof exportAppliedCanon>[0];

export function Outcomes({
  scope,
  title,
  readOnly = false,
}: {
  scope: Scope;
  title: string;
  readOnly?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [bookSource, setBookSource] = useState<'draft' | 'canon'>('draft');
  const [includeToc, setIncludeToc] = useState(true);
  const [includeAppliedCanon, setIncludeAppliedCanon] = useState(true);
  const [includeVerifiedResearch, setIncludeVerifiedResearch] = useState(false);
  const [shortWarnings, setShortWarnings] = useState<WebNovelValidation['shortChapters']>([]);
  const [paperPreview, setPaperPreview] = useState<PublishChapter[]>();

  async function collectPublishChapters(): Promise<PublishChapter[]> {
    const listed = await workspace('story.listKind', {
      ...scope,
      kind: 'chapter',
      after: null,
    });
    const ordered = [...listed.items].sort(
      (a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER),
    );
    const chapters: PublishChapter[] = [];
    for (const item of ordered) {
      const rev = await workspace('story.manuscriptRead', {
        ...scope,
        id: item.id,
        version: item.version,
        revision: null,
      });
      chapters.push({
        id: item.id,
        order: item.order,
        title: item.title,
        content: rev.content,
      });
    }
    return chapters;
  }

  function triggerBinaryDownload(filename: string, bytes: Uint8Array, mime: string) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const url = URL.createObjectURL(new Blob([copy], { type: mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportPublishFormat(format: 'txt_zip' | 'docx' | 'epub' | 'preview') {
    if (busy) return;
    setBusy(true);
    setStatus('');
    setError('');
    setShortWarnings([]);
    try {
      const chapters = await collectPublishChapters();
      if (chapters.length === 0) {
        setStatus('当前分支没有可导出的章节正文。');
        return;
      }
      const stem = fileStem(title || 'NovelOS');
      if (format === 'preview') {
        setPaperPreview(chapters);
        setStatus(`已载入 ${chapters.length} 章亮色纸面预览。`);
      } else if (format === 'txt_zip') {
        const { bytes, validation } = buildWebNovelTxtZip(title, chapters);
        setShortWarnings(validation.shortChapters);
        triggerBinaryDownload(`${stem}-网文分章TXT.zip`, bytes, 'application/zip');
        setStatus(
          `已生成网文分章 TXT 压缩包（共 ${validation.totalChapters} 章，${validation.totalChars} 字）。`,
        );
      } else if (format === 'docx') {
        const bytes = buildStandardDocxBytes(title, chapters);
        triggerBinaryDownload(
          `${stem}-标准投稿.docx`,
          bytes,
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        );
        setStatus(`已生成标准投稿 DOCX（共 ${chapters.length} 章）。`);
      } else {
        const bytes = buildEpub3Bytes(title, chapters);
        triggerBinaryDownload(`${stem}.epub`, bytes, 'application/epub+zip');
        setStatus(`已生成标准 EPUB 3 电子书（共 ${chapters.length} 章）。`);
      }
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }
  const options = [
    ['正史正文', (archive = false) => exportAppliedCanon(scope, title, true, archive)],
    ['正式设定集', (archive = false) => exportAppliedCanon(scope, title, false, archive)],
    ['已保存正文草稿', (archive = false) => exportManuscript(scope, title, archive)],
    ['设定集草稿', (archive = false) => exportStoryBible(scope, title, archive)],
    ['研究资料', (archive = false) => exportResearch(scope, title, archive)],
    ['已归档分析', (archive = false) => exportAnalysisLibrary(scope, title, archive)],
    ['已完成章节分析', (archive = false) => exportChapterAnalysisLibrary(scope, title, archive)],
  ] as const;

  async function download(label: string, generate: () => Promise<number>) {
    if (busy) return;
    setBusy(true);
    setStatus('');
    setError('');
    try {
      const count = await generate();
      setStatus(
        count ? `${label}：已发起下载，包含 ${count} 项。` : `${label}：当前分支没有可导出的内容。`,
      );
    } catch (cause) {
      setError(cause instanceof OutcomeArchiveError ? cause.message : explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="成果与导出"
      aria-busy={busy}
      className="story-history"
      style={{ display: 'grid', gap: 16 }}
    >
      <header
        className="work-row"
        style={{
          justifyContent: 'space-between',
          paddingBlockEnd: 10,
          borderBlockEnd: '1px solid var(--border-subtle)',
        }}
      >
        <div className="work-row">
          <FileOutput size={16} strokeWidth={1.6} aria-hidden="true" />
          <h2 style={{ margin: 0, fontSize: 15.5, fontWeight: 600 }}>成果与导出</h2>
        </div>
        <span className="workbench-pill">
          <Lock size={11} strokeWidth={1.7} aria-hidden="true" />
          创作顾问私密对话永不参与导出
        </span>
      </header>
      <section
        className="cie-manifest-summary"
        aria-label="整部作品合集导出"
        style={{ display: 'grid', gap: 12 }}
      >
        <div>
          <strong>整部作品合集导出</strong>
          <p className="work-note" style={{ margin: '4px 0 0' }}>
            按章节顺序合并导出整部作品 Markdown
            或归档包（ZIP），仅读取当前分支授权数据，不包含创作顾问私有内容。
          </p>
        </div>
        <div className="work-row">
          <label>
            正文来源{' '}
            <select
              value={bookSource}
              disabled={busy}
              onChange={(event) => setBookSource(event.currentTarget.value as 'draft' | 'canon')}
            >
              <option value="draft">已保存章节正文草稿</option>
              <option value="canon">已提交正史正文</option>
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={includeToc}
              disabled={busy}
              onChange={(event) => setIncludeToc(event.currentTarget.checked)}
            />{' '}
            附带目录
          </label>
          <label>
            <input
              type="checkbox"
              checked={includeAppliedCanon}
              disabled={busy}
              onChange={(event) => setIncludeAppliedCanon(event.currentTarget.checked)}
            />{' '}
            附带已提交正史设定集
          </label>
          <label>
            <input
              type="checkbox"
              checked={includeVerifiedResearch}
              disabled={busy}
              onChange={(event) => setIncludeVerifiedResearch(event.currentTarget.checked)}
            />{' '}
            附带已核验研究附录
          </label>
        </div>
        <div className="work-row">
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() =>
              void download('整部作品合集', () =>
                exportBookCollection(
                  scope,
                  title,
                  { source: bookSource, includeToc, includeAppliedCanon, includeVerifiedResearch },
                  false,
                ),
              )
            }
          >
            <Download size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>导出整书合集（Markdown）</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void download('整部作品合集归档包', () =>
                exportBookCollection(
                  scope,
                  title,
                  { source: bookSource, includeToc, includeAppliedCanon, includeVerifiedResearch },
                  true,
                ),
              )
            }
          >
            <Download size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>下载整书归档包（ZIP）</span>
          </button>
        </div>

        <div
          style={{
            paddingBlockStart: 10,
            borderBlockStart: '1px solid var(--border-subtle)',
            display: 'grid',
            gap: 8,
          }}
        >
          <span className="work-note">专业投稿与多平台发布格式（本地离线零重依赖生成）：</span>
          <div className="work-row">
            <button
              type="button"
              disabled={busy}
              onClick={() => void exportPublishFormat('txt_zip')}
            >
              <Download size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>网文分章 TXT（ZIP）</span>
            </button>
            <button type="button" disabled={busy} onClick={() => void exportPublishFormat('docx')}>
              <Download size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>标准投稿 DOCX</span>
            </button>
            <button type="button" disabled={busy} onClick={() => void exportPublishFormat('epub')}>
              <Download size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>EPUB 3 电子书</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void exportPublishFormat('preview')}
            >
              <BookOpen size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>亮色纸面预览</span>
            </button>
          </div>
          {shortWarnings.length > 0 && (
            <div className="workbench-locate-banner" role="status">
              <strong>网文字数提醒（{shortWarnings.length} 章低于 1000 字）</strong>
              <ul className="work-list">
                {shortWarnings.map((item) => (
                  <li key={item.title}>
                    {item.title} · 当前 {item.chars} 字
                  </li>
                ))}
              </ul>
            </div>
          )}
          {paperPreview && (
            <section
              className="prose-surface"
              style={{
                colorScheme: 'light',
                background: '#faf8f3',
                color: '#1f1e1a',
                padding: '20px 26px',
                borderRadius: 8,
                border: '1px solid var(--border-control)',
                maxBlockSize: 380,
                overflowY: 'auto',
              }}
              aria-label="亮色纸面实时预览"
            >
              <div
                className="work-row"
                style={{ justifyContent: 'space-between', marginBlockEnd: 12 }}
              >
                <strong>{title} · 纸面校稿预览</strong>
                <button type="button" onClick={() => setPaperPreview(undefined)}>
                  收起预览
                </button>
              </div>
              {paperPreview.map((ch) => (
                <article key={ch.id} style={{ marginBlockEnd: 20 }}>
                  <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>{ch.title}</h3>
                  <p
                    style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.85, fontSize: 14.5 }}
                  >
                    {ch.content.slice(0, 600)}
                    {ch.content.length > 600 ? '……' : ''}
                  </p>
                </article>
              ))}
            </section>
          )}
        </div>
      </section>
      <ManuscriptImport scope={scope} readOnly={readOnly} />
      <ul className="work-list">
        {options.map(([label, generate]) => (
          <li key={label} className="work-row">
            <span>{label}</span>
            <div className="work-row">
              <button type="button" disabled={busy} onClick={() => void download(label, generate)}>
                导出 Markdown
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void download(`${label}归档包`, () => generate(true))}
              >
                下载 ZIP
              </button>
            </div>
          </li>
        ))}
      </ul>
      {busy && <p role="status">正在读取作品成果…</p>}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
      <AnalysisLibrary key={`${scope.projectId}:${scope.branchId}`} scope={scope} />
      <ChapterAnalysisLibrary key={`${scope.projectId}:${scope.branchId}`} scope={scope} />
    </section>
  );
}

function ChapterAnalysisLibrary({ scope }: { scope: Scope }) {
  const { projectId, branchId } = scope;
  const [items, setItems] = useState<ChapterAnalysisSummary[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    void workspace('workflow.analysisList', { projectId, branchId, after: null })
      .then((batch) => {
        if (live) {
          setItems(batch);
          setMore(batch.length === 20);
        }
      })
      .catch((cause: unknown) => {
        if (live) setError(explain(cause));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [projectId, branchId]);

  async function loadMore() {
    setBusy(true);
    setError('');
    try {
      const batch = await workspace('workflow.analysisList', {
        ...scope,
        after: items.at(-1)?.id ?? null,
      });
      setItems((previous) => [...previous, ...batch]);
      setMore(batch.length === 20);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  async function exportItem(item: ChapterAnalysisSummary) {
    setBusy(true);
    setError('');
    try {
      const detail = await workspace('workflow.read', { ...scope, runId: item.id });
      if (!exportChapterAnalysis(scope, detail, item.chapterTitle))
        setError('章节分析结果不完整，无法导出。');
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="已完成章节分析" aria-busy={busy}>
      <h3>已完成章节分析</h3>
      {busy && <p role="status">正在读取章节分析…</p>}
      {error && <p role="alert">{error}</p>}
      {!items.length && !busy && !error && <p>当前分支没有已完成的章节分析。</p>}
      <ul className="work-list">
        {items.map((item) => (
          <li className="work-row" key={item.id}>
            <div>
              <strong>{item.chapterTitle ?? item.chapterId}</strong>
              <p>
                {item.definitionName ?? workflowLabel(item.definition)} · 档案版本{' '}
                {item.chapterVersion} · 正文版本 {item.manuscriptRevision}
              </p>
              <time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString()}</time>
            </div>
            <div className="work-row">
              <a href={`#/command?workflow=${item.id}`}>查看分析</a>
              <button type="button" disabled={busy} onClick={() => void exportItem(item)}>
                导出 Markdown
              </button>
            </div>
          </li>
        ))}
      </ul>
      {more && (
        <button type="button" disabled={busy} onClick={() => void loadMore()}>
          加载更多
        </button>
      )}
    </section>
  );
}

function AnalysisLibrary({ scope }: { scope: Scope }) {
  const [items, setItems] = useState<AnalysisSummary[]>([]);
  const [more, setMore] = useState(false);
  const [selected, setSelected] = useState<SavedAnalysis>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const { projectId, branchId } = scope;

  useEffect(() => {
    let live = true;
    void workspace('analysis.list', { projectId, branchId, after: null })
      .then((batch) => {
        if (live) {
          setItems(batch);
          setMore(batch.length === 20);
        }
      })
      .catch((cause: unknown) => {
        if (live) setError(explain(cause));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [projectId, branchId]);

  async function load(id?: string) {
    setBusy(true);
    setError('');
    try {
      if (id) setSelected(await workspace('analysis.read', { ...scope, id }));
      else {
        const batch = await workspace('analysis.list', {
          ...scope,
          after: items.at(-1)?.id ?? null,
        });
        setItems([...items, ...batch]);
        setMore(batch.length === 20);
      }
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  const report = selected?.report;
  return (
    <section aria-label="已归档分析" aria-busy={busy}>
      <h3>已归档分析</h3>
      {busy && <p role="status">正在读取分析成果…</p>}
      {error && <p role="alert">{error}</p>}
      {!items.length && !busy && !error && <p>当前分支没有已归档的分析。</p>}
      <ul className="work-list">
        {items.map((item) => (
          <li className="work-row" key={item.id}>
            <span>
              {item.summary} · 来源版本 {item.targetVersion}
            </span>
            <button
              type="button"
              disabled={busy}
              aria-pressed={selected?.id === item.id}
              onClick={() => void load(item.id)}
            >
              查看
            </button>
          </li>
        ))}
      </ul>
      {more && (
        <button type="button" disabled={busy} onClick={() => void load()}>
          加载更多
        </button>
      )}
      {selected && report && (
        <div className="story-history">
          <h4>{report.summary}</h4>
          <p>
            来源档案：{report.targetId} · 版本 {report.targetVersion}
          </p>
          {report.skill && (
            <SkillSource
              name={report.skill.name}
              query={{ ...scope, id: report.skill.id, version: report.skill.version }}
            />
          )}
          <label>
            分析正文
            <textarea readOnly rows={8} value={report.analysis} />
          </label>
          <p>
            档案草稿引文：<q>{report.source_quote}</q>
          </p>
          <SpecialistCitations
            scope={scope}
            citations={report.researchCitations}
            sources={report.researchSources}
            pack={report.knowledgePack}
          />
          <SpecialistStorySources sources={report.storySources} />
          <EvaluationDetails evaluation={report.evaluation} />
          {!!report.caveats.length && (
            <ul>
              {report.caveats.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          )}
          <button type="button" onClick={() => exportSavedAnalysis(selected)}>
            导出分析 Markdown
          </button>
        </div>
      )}
    </section>
  );
}
