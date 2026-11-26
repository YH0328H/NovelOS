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
