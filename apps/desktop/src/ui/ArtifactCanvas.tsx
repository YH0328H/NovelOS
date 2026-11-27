import { useState } from 'react';
import { Check, FileText, Sparkles, X } from './icons';
import { useToast } from './ToastProvider';

export type ChatArtifact = {
  id: string;
  title: string;
  kind: string;
  content: string;
};

type Props = {
  artifacts: ChatArtifact[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
  onAnnotate: (promptText: string) => void;
};

/** Right-side Artifacts review canvas supporting inline paragraph annotation & copy/proceed. */
export function ArtifactCanvas({ artifacts, activeId, onSelect, onClose, onAnnotate }: Props) {
  const toast = useToast();
  const [comment, setComment] = useState('');
  const [copied, setCopied] = useState(false);

  if (artifacts.length === 0) return null;
  const current = artifacts.find((a) => a.id === activeId) ?? artifacts[artifacts.length - 1]!;

  async function copyContent() {
    try {
      await navigator.clipboard.writeText(current.content);
      setCopied(true);
      toast.push('已复制 Artifact 内容到剪贴板', { tone: 'success' });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.push('复制失败，请手动选中复制', { tone: 'error' });
    }
  }

  function submitAnnotation() {
    const clean = comment.trim();
    if (!clean) return;
    onAnnotate(`请针对产出物《${current.title}》按以下批注进行迭代修改：\n${clean}`);
    setComment('');
  }

  return (
    <aside className="artifact-canvas" aria-label="Artifacts 成果画布">
      <header className="artifact-canvas-head">
        <div className="artifact-canvas-title">
          <FileText size={14} strokeWidth={1.7} aria-hidden="true" />
          <strong>{current.title}</strong>
        </div>
        <div className="work-row">
          <button type="button" className="swiss-btn" onClick={() => void copyContent()}>
            {copied ? <Check size={12} strokeWidth={2} aria-hidden="true" /> : null}
            <span>{copied ? '已复制' : '复制全文'}</span>
          </button>
          <button type="button" className="icon-btn" aria-label="关闭画布" onClick={onClose}>
            <X size={14} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
      </header>

      {artifacts.length > 1 && (
        <div className="artifact-tabs" role="tablist" aria-label="产出物切换">
          {artifacts.map((art, idx) => (
            <button
              key={art.id}
              type="button"
              role="tab"
              aria-selected={art.id === current.id}
              className={`artifact-tab${art.id === current.id ? ' is-active' : ''}`}
              onClick={() => onSelect(art.id)}
            >
              #{idx + 1} {art.title}
            </button>
          ))}
        </div>
      )}

      <div className="artifact-canvas-body">
        <pre className="artifact-prose">{current.content}</pre>
      </div>

      <footer className="artifact-annotate-bar">
        <input
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submitAnnotation();
            }
          }}
          placeholder="对此产出物写行内批注（例如：加强冲突张力、减少旁白）…"
        />
        <button
          type="button"
          className="swiss-btn is-primary"
          disabled={!comment.trim()}
          onClick={submitAnnotation}
        >
          <Sparkles size={12} strokeWidth={1.8} aria-hidden="true" />
          <span>批注迭代</span>
        </button>
      </footer>
    </aside>
  );
}
