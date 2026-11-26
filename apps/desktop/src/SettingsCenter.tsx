import { useState } from 'react';
import { Backups } from './Backups';
import { ContextCacheSettings } from './ContextCacheSettings';
import { ModelSettings } from './ModelSettings';
import { HardDrive, Layers, Palette, ShieldCheck, SlidersHorizontal, Sparkles } from './ui/icons';
import { ThemeStudio } from './ui/ThemeStudio';
import type { SkinId } from './ui/theme';
import { WorkflowBudgets } from './WorkflowBudgets';

type SettingsSection = 'appearance' | 'models' | 'cache' | 'budgets' | 'permissions' | 'backups';

const sections: readonly [SettingsSection, string][] = [
  ['appearance', 'Theme Studio 皮肤'],
  ['models', '模型连接'],
  ['cache', '上下文缓存'],
  ['budgets', '预算预设与限额'],
  ['permissions', '权限与治理'],
  ['backups', '备份与恢复'],
];

export function SettingsCenter({
  projectId,
  projectName,
  archived,
  skin,
  onSelectSkin,
  onRestore,
}: {
  projectId?: string;
  projectName?: string;
  archived: boolean;
  skin?: SkinId;
  onSelectSkin?: (skin: SkinId) => void;
  onRestore: () => void;
}) {
  const [section, setSection] = useState<SettingsSection>('appearance');

  function renderIcon(key: SettingsSection) {
    switch (key) {
      case 'appearance':
        return <Palette size={14} strokeWidth={1.6} aria-hidden="true" />;
      case 'models':
        return <Sparkles size={14} strokeWidth={1.6} aria-hidden="true" />;
      case 'cache':
        return <Layers size={14} strokeWidth={1.6} aria-hidden="true" />;
      case 'budgets':
        return <SlidersHorizontal size={14} strokeWidth={1.6} aria-hidden="true" />;
      case 'permissions':
        return <ShieldCheck size={14} strokeWidth={1.6} aria-hidden="true" />;
      case 'backups':
        return <HardDrive size={14} strokeWidth={1.6} aria-hidden="true" />;
    }
  }

  return (
    <section className="settings-shell" aria-label="统一配置中心">
      <aside className="settings-nav" aria-label="配置分类">
        <div className="settings-nav-head">
          <strong>配置中心</strong>
          <span className="work-note">
            {projectName ? `${projectName}${archived ? '（只读）' : ''}` : '全局会话模式'}
          </span>
        </div>
        <div className="nav-group-items" role="tablist" aria-orientation="vertical">
          {sections.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={section === key}
              className={`settings-nav-item${section === key ? ' is-active' : ''}`}
              onClick={() => setSection(key)}
            >
              {renderIcon(key)}
              <span>{label}</span>
            </button>
          ))}
        </div>
      </aside>

      <div role="tabpanel" className="settings-content">
        {section === 'appearance' && <ThemeStudio skin={skin} onSelectSkin={onSelectSkin} />}
        {section === 'models' && <ModelSettings />}
        {section === 'cache' && <ContextCacheSettings />}
        {section === 'budgets' && (
          <div style={{ display: 'grid', gap: 14 }}>
            <section className="story-history" aria-label="任务预算预设说明">
              <strong>任务预算三档预设（04 §11）</strong>
              <ul className="work-list" style={{ marginBlockStart: 8 }}>
                <li>
                  <strong>质量优先</strong>：131,072 Token · 300 秒 · 最低质量「无连贯性发现」
                </li>
                <li>
                  <strong>均衡</strong>：65,536 Token · 180 秒 · 最低质量「作者审阅所有发现」
                </li>
                <li>
                  <strong>成本优先</strong>：32,768 Token · 120 秒 · 最低质量「作者审阅所有发现」
                </li>
              </ul>
              <p className="work-note" style={{ marginBlockStart: 8, marginBlockEnd: 0 }}>
                以上预设可在「写作工作台 → AI 写作」一键切换，系统不会静默降低任何质量门槛。
              </p>
            </section>
            <WorkflowBudgets projectId={projectId} readOnly={archived} />
          </div>
        )}
        {section === 'permissions' && (
          <section className="story-history" aria-label="权限与能力限制入口">
            <strong>权限、能力限制与审批治理</strong>
            <p className="work-note" style={{ marginBlock: '8px 12px' }}>
              NovelOS 严格分离「自主等级（仅分析 / 起草待审 / 逐步确认）」与「操作权限」：模型与
              Agent 永远无法绕过作者审批写入正史或受保护记忆。
            </p>
            <div className="work-list">
              <li>
                <a href="#/command">前往 Command Center 管理全局 / 作品 / 分支能力限制 →</a>
              </li>
              <li>
                <a href="#/agents">管理自定义 Agent 与权限策略 →</a>
              </li>
              <li>
                <a href="#/extensions">管理写作技能、知识包与只读 MCP 连接器 →</a>
              </li>
              <li>
                <a href="#/approvals">查看审批中心待处理队列 →</a>
              </li>
            </div>
          </section>
        )}
        {section === 'backups' && <Backups canRestore={!projectId} onRestore={onRestore} />}
      </div>
    </section>
  );
}
