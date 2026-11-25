import { useState } from 'react';
import { Backups } from './Backups';
import { ContextCacheSettings } from './ContextCacheSettings';
import { ModelSettings } from './ModelSettings';
import { WorkflowBudgets } from './WorkflowBudgets';

type SettingsSection = 'models' | 'cache' | 'budgets' | 'permissions' | 'backups';

const sections: readonly [SettingsSection, string][] = [
  ['models', '模型连接'],
  ['cache', '上下文缓存'],
  ['budgets', '预算预设与限额'],
  ['permissions', '权限与能力限制'],
  ['backups', '备份与恢复'],
];

export function SettingsCenter({
  projectId,
  projectName,
  archived,
  onRestore,
}: {
  projectId?: string;
  projectName?: string;
  archived: boolean;
  onRestore: () => void;
}) {
  const [section, setSection] = useState<SettingsSection>('models');

  return (
    <section className="story-history" aria-label="统一配置中心">
      <div className="work-row">
        <h2>统一配置中心</h2>
        <span className="workbench-pill">
          {projectName ? `当前作品：${projectName}${archived ? '（已归档）' : ''}` : '全局会话模式'}
        </span>
      </div>
      <div className="workbench-tabs" role="tablist" aria-label="配置分类">
        {sections.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={section === key}
            className={section === key ? 'workbench-tab active' : 'workbench-tab'}
            onClick={() => setSection(key)}
          >
            {label}
          </button>
        ))}
      </div>

      <div role="tabpanel" className="story-history">
        {section === 'models' && <ModelSettings />}
        {section === 'cache' && <ContextCacheSettings />}
        {section === 'budgets' && (
          <div className="story-history">
            <section className="cie-manifest-summary" aria-label="任务预算预设说明">
              <strong>任务预算三档预设（04 §11）</strong>
              <ul className="work-list">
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
              <p className="workbench-editor-footer">
                以上预设可在「写作工作台 → AI 写作」普通模式一键切换，系统不会静默降低任何质量门槛。
              </p>
            </section>
            <WorkflowBudgets projectId={projectId} readOnly={archived} />
          </div>
        )}
        {section === 'permissions' && (
          <section className="cie-manifest-summary" aria-label="权限与能力限制入口">
            <strong>权限、能力限制与审批治理</strong>
            <p className="workbench-editor-footer">
              NovelOS 严格分离「自主等级（L1–L4）」与「操作权限」：模型与 Agent 永远无法绕过作者审批写入正史或受保护记忆。
            </p>
            <div className="work-row">
              <a href="#/command">前往 Command Center 管理全局/作品/分支能力限制 →</a>
              <a href="#/agents">管理自定义 Agent 与权限策略 →</a>
              <a href="#/extensions">管理写作技能、知识包与只读 MCP 连接器 →</a>
              <a href="#/approvals">查看审批中心队列 →</a>
            </div>
          </section>
        )}
        {section === 'backups' && (
          <Backups canRestore={!projectId} onRestore={onRestore} />
        )}
      </div>
    </section>
  );
}
