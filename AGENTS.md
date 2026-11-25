# NovelOS 工程协作约定

NovelOS 是以作者为中心的 AI 原生长篇小说创作工作台，坚持本地优先、单用户优先、模块化单体及既定七层架构。

## 规范入口

- 从[规范索引](docs/specifications/README.md)进入，按其顺序完整阅读与任务相关的规范，再核对相关 [ADR](docs/architecture/decisions/)、[当前验收报告](docs/reports/NOVELOS_PHASE_0_FINAL_READINESS_REPORT.md)、[工程规范](docs/development/ENGINEERING_STANDARDS.md)和模块文件。
- 开发任务可显式调用 `$novelos-development`，或明确要求读取[项目开发流程](.agents/skills/novelos-development/SKILL.md)。不依赖自动加载；调用不授予执行权限。

## 架构与目录

- `apps/backend`：Python/FastAPI 本地 API；领域代码不得依赖 FastAPI、SQLAlchemy、供应商 SDK 或第三方 Agent Runtime，使用应用层和适配器。`apps/desktop`：React/TypeScript/Vite，Phase 1 集成 Tauri 2。`packages/shared-types`：共享传输契约，优先由 OpenAPI 生成或验证，不重复编写领域规则。`docs` 存放规范、ADR、设计、工程指南与实测报告。
- Project/Branch 范围由后端校验，跨作品默认拒绝。模型只经 Model Gateway；Agent/Skill/Tool/Workflow 职责独立，自主权不等于操作权限。Creative Advisor 私有输出保持隔离。不得擅自引入云同步、微服务、核心框架替换或静默降低质量门槛。
- 空间入口按 ADR-002/003，2D 保持操作等价，演示数据不能显示为真实状态。

## 作者审批与权限

- Draft、Proposal、Canon、Memory 分离；受保护变更须经作者审批，再由 Project State Manager 正式提交。`Approved` 不等于 `Applied`；Agent 不得绕过提交入口修改 Canon 或受保护 Memory，Phase 2–4 也无旁路。
- 只有已批准的 ADR 才能修订核心规范，且仅以其批准范围为准。参考资料不自动成为依赖。发现冲突、缺失契约或重大风险，记录证据、影响与替代方案，暂停相关实现，等待作者决定。阶段门槛与作者确认都满足后才进入下一阶段。

## 交付纪律

- 先只读检查 Git 和现有文件，再给出实施计划。保护用户改动，不清理未知文件、不改历史。`main` 为稳定版本，`develop` 为集成分支；日常变更从 `develop` 建 `feature/*` 或 `fix/*`，小步提交、审查后合并。以本次授权为准，不擅自提交、推送、安装或修改系统。
- 用锁定安装；真实凭据只在获授权的本机配置或秘密管理器，勿写入提交、日志、前端或截图。新增依赖先说明用途、兼容、来源和回退。
- 对变更补测试或说明无法测试的原因；隔离、权限、正式提交需负例，契约需同步。每阶段记录范围、依据、文件、命令和退出码、人工验收、限制与待定 ADR。只为实际执行的检查声明通过；准备文件、语法检查、依赖解析和对外接口联通是不同证据。
