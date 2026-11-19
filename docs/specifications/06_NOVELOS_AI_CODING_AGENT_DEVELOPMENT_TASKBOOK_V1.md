# NovelOS AI Coding Agent 开发任务书 V1.0

## 1. 任务书目的

本任务书用于指导 AI Coding Agent 在 NovelOS 仓库中按阶段实施工程。AI Coding Agent 是工程执行者，不是产品主权决策者。必须遵循系统设计文档、工程实施方案和核心子系统规范。

## 2. 执行总规则

1. 开始前检查仓库结构、现有代码、依赖和 Git 状态；不得覆盖未知文件。
2. 先阅读与当前任务相关的文档，不要一次性加载所有参考资料。
3. 不得擅自改变架构、领域边界、权限、审批和数据隔离规则。
4. 先写实施计划，再修改代码；按小步提交可验证结果。
5. 每次修改必须包含测试或明确说明无法测试的原因。
6. 不得伪称测试、构建、安装或运行成功。
7. 发现设计冲突、缺失契约或重大技术风险时暂停相关实现并提出 ADR。
8. 不得把密钥写入仓库；使用环境变量和本地配置模板。
9. 任何正式 Canon 写入都必须经过 Project State Manager。
10. 变更应保持可回滚，避免无关重构。

## 3. 必读文档

- `docs/specifications/01_NOVELOS_ENGINEERING_IMPLEMENTATION_PLAN_V1.md`
- `docs/specifications/02_NOVELOS_ENGINEERING_REFERENCE_APPENDIX_V1.md`
- `docs/specifications/03_NOVELOS_FRONTIER_THEORY_AND_TECHNICAL_INDEX_V1.md`
- `docs/specifications/04_NOVELOS_COMPLETE_SYSTEM_DESIGN_V1.md`
- `docs/specifications/05_NOVELOS_CORE_SUBSYSTEM_DETAILED_DESIGN_V1.md`

## 4. 当前仓库基线

初始 Starter 包含 React + TypeScript + Vite 前端骨架和 FastAPI 后端骨架。当前不能假设依赖已安装、测试已运行或 Tauri 已集成。执行前必须检查真实状态。

## 5. Phase 0：工程基线

任务：
- 检查并规范 monorepo 目录。
- 建立统一 README、开发环境说明和环境变量模板。
- 固定 Python 与 Node 工具链版本。
- 建立 lint、format、type-check、test 命令。
- 建立基础 CI（若仓库环境允许）。
- 统一日志格式、错误结构和 correlation_id。

验收：新环境按文档可复现安装；基础检查命令可运行；不包含真实密钥。

## 6. Phase 1：桌面与后端基础

任务：
- 集成 Tauri 2 桌面壳。
- 完善 React 应用入口、路由、布局和基础组件。
- 完善 FastAPI 应用工厂、配置、生命周期和健康检查。
- 建立 SQLAlchemy 2、SQLite 连接与 Alembic 初始迁移。
- 建立 API 契约和前后端类型同步机制。

验收：桌面开发模式可启动；后端健康检查通过；数据库可初始化和迁移；前后端可完成一次健康检查请求。

## 7. Phase 2：Project Domain

任务：
- 实现 Author、Project、Branch 基础模型。
- 实现作品创建、查询、更新、归档 API。
- 实现 Project 数据隔离测试。
- 建立项目工作区 UI。

Phase 2–4 涉及需审批的正式数据时，按 [ADR-001](../architecture/decisions/ADR-001-APPROVAL-AND-COMMIT-ORDER.md) 可先交付最小 Proposal 与作者审批；须保持 Draft、审批通过和事务应用状态分离，禁止临时正式写入口。Phase 6 补全 Approval Center 和治理流程。

验收：可以创建并切换多个作品；跨 Project 查询被隔离；数据可持久化重启恢复。

## 8. Phase 3：Creative Engine

任务：
- 实现模糊创意输入与解析契约。
- 实现 EXPLICIT、INFERRED、OPEN、CONSTRAINT 分类。
- 实现方向提案及作者选择操作。
- 实现 Creative Blueprint 与 Intent Anchor 持久化。

验收：作者可修改、组合、拒绝、暂存方向；推断内容不会自动变成明确设定；确认状态可追溯。

## 9. Phase 4：Story Domain

任务：
- 实现 Character、CharacterRelationship、WorldEntity、StoryArc、Chapter、NarrativeEvent。
- 建立基础档案管理 UI。
- 建立领域规则与版本基础。

验收：实体归属 Project；基础关联正确；修改有审计或版本记录。

## 10. Phase 5：模型、Agent Runtime 与 CIE

任务：
- 实现 Model Gateway，先接入一个 Provider。
- 实现 AgentDefinition、AgentRun、Skill、Tool 的基础契约。
- 实现 CIE 四层上下文组装与 Context Manifest。
- 实现 Writer 章节草稿生成。
- 记录模型调用、Token、费用、耗时和错误。

验收：生成请求可追踪；上下文来源和版本可查；模型供应商通过 Adapter 隔离；Agent 不可越权写入 Canon。

## 11. Phase 6：Proposal 与正式提交

任务：
- 实现 Proposal 状态机。
- 实现 Approval Center。
- 实现 Project State Manager 的事务提交、版本创建、审计和事件。
- 实现拒绝、延期、批准、应用和回滚流程。

验收：Approved 与 Applied 区分；未经批准不能正式写入；提交失败无部分写入；历史版本可恢复。

## 12. Phase 7：质量、预算与 Command Center

任务：
- 实现基础质量评估接口和任务类型维度。
- 实现 Task Budget Manager 的基础 Token/费用/时间/质量限制。
- 实现多层预算预留与并发协调的最小版本。
- 实现 Command Center 任务、Agent、工作流、Token、质量和审批视图。

验收：任务状态与实际执行一致；预算超限按配置暂停/请求授权/优化；指标可追溯；优化不静默降低质量。

## 13. 每个任务的交付格式

AI Coding Agent 每次执行应输出：
1. 任务目标与范围。
2. 读取的相关规范。
3. 现状检查结果。
4. 实施计划。
5. 修改文件清单。
6. 关键实现说明。
7. 测试命令与真实结果。
8. 未完成事项和风险。
9. 是否需要 ADR 或作者决策。

## 14. 完成定义（Definition of Done）

- 代码符合项目结构与类型约束。
- 关键逻辑有测试。
- 相关测试真实执行并记录结果。
- API 与领域契约同步。
- 权限、Project 隔离和审计要求通过验证。
- 文档更新与实现一致。
- 无未说明的 TODO、模拟成功或隐藏失败。
- 可由下一位开发者复现运行。

## 15. 变更控制

任何涉及七层架构、Project 隔离、Canon 写入、Proposal 审批、Memory/Canon 边界、Creative Advisor 隔离、自主权与权限、核心框架依赖、云同步或质量门槛的变更，必须先提交影响分析和 ADR，等待作者明确批准后实施。
