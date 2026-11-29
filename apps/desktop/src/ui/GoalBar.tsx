import { useEffect, useRef, useState } from 'react';
import type { CommandBranchOverview } from '../../../../packages/shared-types/desktop-workspace';
import {
  Activity,
  Clock,
  GitBranch,
  Keyboard,
  MessageSquareLock,
  Palette,
  ShieldCheck,
} from './icons';
import { COCKPIT_MODES, getSkinDefinition, type CockpitMode, type SkinId } from './theme';

export const WRITING_DELTA_EVENT = 'novelos:writing-delta';
const GOAL_KEY = 'novelos.dailyWritingGoal';
const PROGRESS_KEY = 'novelos.dailyWritingProgress';
const DEFAULT_GOAL = 3000;
type WritingProgress = { day: string; net: number };

export function parseWritingGoal(value: string): number | undefined {
  const result = Number(value);
  return /^\d+$/.test(value) && Number.isSafeInteger(result) && result > 0 ? result : undefined;
}

export function updateWritingProgress(
  previous: WritingProgress | undefined,
  delta: number,
  now: Date,
): WritingProgress {
  const day = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
  return { day, net: (previous?.day === day ? previous.net : 0) + delta };
}

function readWritingProgress(): WritingProgress | undefined {
  try {
    const saved = JSON.parse(
      localStorage.getItem(PROGRESS_KEY) ?? 'null',
    ) as WritingProgress | null;
    if (saved && typeof saved.day === 'string' && Number.isSafeInteger(saved.net)) return saved;
  } catch {
    // Progress can still be tracked in the current window.
  }
}

type Props = {
  mode: CockpitMode;
  onCycleMode: () => void;
  projectName?: string;
  branchName?: string;
  isNonPrimaryBranch: boolean;
  telemetry?: CommandBranchOverview;
  skin: SkinId;
  onCycleSkin: () => void;
  sideChatOpen: boolean;
  onToggleSideChat: () => void;
  onOpenRewind: () => void;
  onOpenShortcuts: () => void;
};

export function GoalBar({
  mode,
  onCycleMode,
  projectName,
  branchName,
  isNonPrimaryBranch,
  telemetry,
  skin,
  onCycleSkin,
  sideChatOpen,
  onToggleSideChat,
  onOpenRewind,
  onOpenShortcuts,
}: Props) {
  const [dailyGoal, setDailyGoal] = useState(() => {
    try {
      return parseWritingGoal(localStorage.getItem(GOAL_KEY) ?? '') ?? DEFAULT_GOAL;
    } catch {
      return DEFAULT_GOAL;
    }
  });
  const [progress, setProgress] = useState(() =>
    updateWritingProgress(readWritingProgress(), 0, new Date()),
  );
  const [goalInput, setGoalInput] = useState<string>();
  const goalButton = useRef<HTMLButtonElement>(null);
  const returnGoalFocus = useRef(false);
  useEffect(() => {
    if (goalInput === undefined && returnGoalFocus.current) {
      returnGoalFocus.current = false;
      goalButton.current?.focus();
    }
  }, [goalInput]);

  useEffect(() => {
    let current = updateWritingProgress(readWritingProgress(), 0, new Date());
    const refresh = () => {
      const next = updateWritingProgress(readWritingProgress() ?? current, 0, new Date());
      if (next.day !== current.day || next.net !== current.net) {
        current = next;
        setProgress(next);
      }
    };
    const receive = (event: Event) => {
      const delta = (event as CustomEvent<unknown>).detail;
      if (typeof delta !== 'number' || !Number.isSafeInteger(delta)) return;
      current = updateWritingProgress(readWritingProgress() ?? current, delta, new Date());
      setProgress(current);
      try {
        localStorage.setItem(PROGRESS_KEY, JSON.stringify(current));
      } catch {
        // Keep displaying the live count when persistence is unavailable.
      }
    };
    const sync = (event: StorageEvent) => {
      if (event.key === PROGRESS_KEY) refresh();
      if (event.key === GOAL_KEY)
        setDailyGoal(parseWritingGoal(event.newValue ?? '') ?? DEFAULT_GOAL);
    };
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener(WRITING_DELTA_EVENT, receive);
    window.addEventListener('storage', sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(WRITING_DELTA_EVENT, receive);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const enteredGoal = goalInput === undefined ? undefined : parseWritingGoal(goalInput);
  const number = new Intl.NumberFormat('zh-CN');
  const percent = Math.floor((Math.max(0, progress.net) / dailyGoal) * 100);
  const modeDef = COCKPIT_MODES.find((item) => item.id === mode) ?? COCKPIT_MODES[0]!;
  const skinDef = getSkinDefinition(skin);
  const running = (telemetry?.running ?? 0) + (telemetry?.queued ?? 0);
  const approvals = telemetry?.approvals ?? 0;

  return (
    <footer className="goalbar" aria-label="Cockpit 目标与实时状态栏">
      <div className="goalbar-group">
        <button
          type="button"
          className={`goalbar-mode-pill is-${mode}`}
          onClick={onCycleMode}
          title={`${modeDef.description}（Shift+Tab 快速轮换）`}
        >
          <span>{modeDef.short}</span>
          <span className="goalbar-mode-sub">{modeDef.label.split(' ')[0]}</span>
        </button>

        {projectName ? (
          <span className={`goalbar-item${isNonPrimaryBranch ? ' is-branch-warn' : ''}`}>
            <GitBranch size={12} strokeWidth={1.7} aria-hidden="true" />
            <span>
              {projectName} / {branchName ?? 'main'}
            </span>
          </span>
        ) : (
          <a className="goalbar-item" href="#/projects">
            <span>未选择作品 · 前往作品库</span>
          </a>
        )}
      </div>

      <div className="goalbar-group">
        {goalInput === undefined ? (
          <button
            type="button"
            ref={goalButton}
            className="goalbar-item"
            title="调整每日码字目标"
            onClick={() => setGoalInput(String(dailyGoal))}
          >
            今日 {progress.net >= 0 ? '+' : ''}
            {number.format(progress.net)} / {number.format(dailyGoal)} 字 ({percent}%)
          </button>
        ) : (
          <form
            className="goalbar-item"
            onSubmit={(event) => {
              event.preventDefault();
              if (enteredGoal === undefined) return;
              setDailyGoal(enteredGoal);
              try {
                localStorage.setItem(GOAL_KEY, String(enteredGoal));
              } catch {
                // The in-memory goal remains active.
              }
              returnGoalFocus.current = true;
              setGoalInput(undefined);
            }}
          >
            <input
              type="text"
              inputMode="numeric"
              aria-label="每日目标字数"
              autoFocus
              value={goalInput}
              size={7}
              onChange={(event) => setGoalInput(event.currentTarget.value)}
            />
            <button type="submit" disabled={enteredGoal === undefined}>
              保存
            </button>
            <button
              type="button"
              onClick={() => {
                returnGoalFocus.current = true;
                setGoalInput(undefined);
              }}
            >
              取消
            </button>
          </form>
        )}
        <a
          className={`goalbar-item${approvals > 0 ? ' is-pending' : ''}`}
          href="#/approvals"
          title="查看待审批正史与受保护记忆提案"
        >
          <ShieldCheck size={12} strokeWidth={1.7} aria-hidden="true" />
          <span>待审 {approvals}</span>
        </a>

        <a
          className={`goalbar-item${running > 0 ? ' is-active' : ''}`}
          href="#/command"
          title="查看运行中的 Agent 与工作流任务"
        >
          <Activity size={12} strokeWidth={1.7} aria-hidden="true" />
          <span>任务 {running}</span>
        </a>

        <button
          type="button"
          className="goalbar-item"
          onClick={onOpenRewind}
          title="打开时间旅行检查点浮层 (Alt+R)"
        >
          <Clock size={12} strokeWidth={1.7} aria-hidden="true" />
          <span>Rewind</span>
        </button>

        <button
          type="button"
          className={`goalbar-item${sideChatOpen ? ' is-active' : ''}`}
          onClick={onToggleSideChat}
          title="展开/收起 SideChat 私密旁路抽屉 (Ctrl+Shift+L)"
        >
          <MessageSquareLock size={12} strokeWidth={1.7} aria-hidden="true" />
          <span>SideChat</span>
        </button>

        <button
          type="button"
          className="goalbar-item"
          onClick={onCycleSkin}
          title="点击热切换 Theme Studio 皮肤"
        >
          <Palette size={12} strokeWidth={1.7} aria-hidden="true" />
          <span>{skinDef.name}</span>
        </button>

        <button
          type="button"
          className="goalbar-item"
          onClick={onOpenShortcuts}
          aria-label="打开快捷键速查表"
          title="键盘快捷键 (?)"
        >
          <Keyboard size={12} strokeWidth={1.7} aria-hidden="true" />
        </button>
      </div>
    </footer>
  );
}
