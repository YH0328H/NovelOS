import { useState, type Ref } from 'react';
import { isImeComposing } from './commands';
import { Sparkles } from './icons';

type Props = {
  busy: boolean;
  readOnly: boolean;
  inputRef?: Ref<HTMLInputElement>;
  onTrigger: (instruction: string) => void;
};

export const POLISH_CLICHES =
  '精修选中段落：用符合人物视角的动作、感官或对白取代套话，保留情节与原有语气。只返回改写后的正文。';

const PRESET_REWRITES: readonly { label: string; prompt: string }[] = [
  { label: '续写', prompt: '承接当前上下文自然续写 2-3 段，保持人物性格与叙事节奏一致。' },
  {
    label: '扩写细节',
    prompt: '扩写选中段落的动作、神态与环境细节，增强画面沉浸感，不改变核心剧情。',
  },
  { label: '五感描写', prompt: '为当前场景补充视觉、听觉、嗅觉、触觉等五感氛围描写，消除白屋感。' },
  {
    label: '去 AI 味润色',
    prompt: POLISH_CLICHES,
  },
  { label: '强化冲突', prompt: '拉高当前对白与动作的心理张力和潜台词冲突，增强戏剧悬念。' },
  { label: '精简提速', prompt: '压缩冗余铺垫，提炼动作与对话，加快本段叙事节奏。' },
];

/** Quick inline AI rewrite toolbar inspired by Sudowrite & NovelCrafter. */
export function InlineRewriteBar({ busy, readOnly, onTrigger, inputRef }: Props) {
  const [custom, setCustom] = useState('');

  return (
    <div className="inline-rewrite-bar" role="toolbar" aria-label="行内 AI 快捷改写">
      <span className="inline-rewrite-label">
        <Sparkles size={13} strokeWidth={1.8} aria-hidden="true" />
        <span>行内 AI</span>
      </span>
      <div className="inline-rewrite-presets">
        {PRESET_REWRITES.map((item) => (
          <button
            key={item.label}
            type="button"
            className="preset-chip"
            disabled={busy || readOnly}
            onClick={() => onTrigger(item.prompt)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="inline-rewrite-custom">
        <input
          ref={inputRef}
          aria-label="自定义改写指令"
          aria-keyshortcuts="Control+K Meta+K"
          value={custom}
          disabled={busy || readOnly}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e.nativeEvent)) return;
            if (e.key === 'Enter' && custom.trim()) {
              e.preventDefault();
              onTrigger(custom.trim());
              setCustom('');
            }
          }}
          placeholder="自定义改写指令（回车触发 Patch Diff）…"
        />
      </div>
    </div>
  );
}
