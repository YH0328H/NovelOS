# NovelOS 核心子系统详细设计与工程启动规范 V1.0

## 1. 文档定位与规则

本文件把系统设计落实为可实现的模块边界、数据契约、状态机、接口和验收要求。它是工程实现规范，不允许 AI Coding Agent 擅自改变已确认的系统原则。未决项必须标注并通过 ADR 决策。

## 2. 核心运行链路

作者输入 → Creative Engine → Intent / Blueprint → Central Orchestrator → Task Plan → Policy Engine → Agent Runtime → CIE → Agent / Skill / Tool → Result Evaluation → Draft / Proposal → 作者审批 → Approved → Project State Manager 授权并完成正式事务（正式版本、审计、Outbox）→ Applied。Rejected / Deferred 不进入正式应用路径。草稿版本不产生正式变更；详见 [ADR-001](../architecture/decisions/ADR-001-APPROVAL-AND-COMMIT-ORDER.md)。

## 3. 核心模块职责

| 模块 | 负责 | 不负责 |
|---|---|---|
| Creative Engine | 意图理解、方向提案、蓝图形成 | 直接提交 Canon |
| Central Orchestrator | 规划、路由、调度、状态协调 | 执行所有专业任务本身 |
| Policy Engine | 权限与审批判定 | 代替作者做内容决策 |
| Agent Runtime | Agent 生命周期、调用与结果封装 | 绕过状态管理写正式数据 |
| CIE | 上下文检索、排序、编译、清单 | 把推测变成事实 |
| Memory Engine | 记忆提案、版本、召回 | 覆盖 Canon |
| Proposal System | 变更提案与审批状态 | 未批准直接应用 |
| Project State Manager | 正式写入、事务、版本、审计 | 创作内容生成 |

## 4. 基础数据契约

所有核心实体使用 UUID 主键、UTC 时间戳、创建/更新信息和版本字段。Project 相关数据必须带 project_id；具有分支语义的数据还需 branch_id。

关键实体：Author、Project、Branch、CreativeBlueprint、IntentAnchor、Character、CharacterRelationship、WorldEntity、StoryArc、Chapter、NarrativeEvent、EventParticipant、KnowledgeRecord、Foreshadowing、FactLedger、Task、AgentRun、ContextPackage、Proposal、AuditRecord、DocumentVersion。

### 4.1 IntentItem

字段：id、project_id、blueprint_id、content、classification、source_text、confidence、status、created_at。

classification 只能为 EXPLICIT、INFERRED、OPEN、CONSTRAINT。EXPLICIT 来自作者明确表达；INFERRED 是系统推断；OPEN 是待澄清问题；CONSTRAINT 是约束条件。推断项不得伪装为明确需求。

### 4.2 Task

字段：id、project_id、branch_id、task_type、goal、status、priority、budget_ref、depends_on、requested_by、created_at、updated_at。Task 状态至少包括 CREATED、PLANNED、QUEUED、RUNNING、WAITING_APPROVAL、SUCCEEDED、FAILED、CANCELLED。

### 4.3 ContextPackage

字段：id、task_id、project_id、components、token_estimate、manifest、version_fingerprint、created_at。每个 component 包含 source_id、source_version、authority、freshness、relevance、inclusion_reason 和 content_ref。

### 4.4 Proposal

字段：id、project_id、proposal_type、target_entity、change_set、rationale、evidence_refs、risk_level、status、submitted_by、reviewed_by、applied_version。

## 5. Creative Engine

输入可以是模糊想法、明确要求、参考材料或已有作品状态。流程：解析 → 意图分类 → 缺口识别 → 生成 2–4 个方向提案 → 作者选择/修改/组合/拒绝/暂存/重生成 → 形成 Blueprint。

Blueprint 状态：DRAFT、PROPOSED、CONFIRMED、SUPERSEDED、ARCHIVED。只有作者确认或明确授权的流程才能将 Blueprint 标为 CONFIRMED。每个方向说明核心设想、叙事潜力、主要风险、待确认问题和与作者原始意图的关系。

验收：能区分明确要求与推测；可追踪原始输入；支持作者修改和组合；未确认内容不进入正式 Canon。

## 6. Central Orchestrator 与 Policy Engine

OrchestrationRequest 包含目标、project_id、task_type、constraints、budget、autonomy_level 和 requested_capabilities。TaskPlan 使用 DAG 节点与依赖边表示。

执行前逐节点进行 Policy Decision：ALLOW、DENY、REQUIRE_APPROVAL。决策记录规则命中、请求权限、任务范围、授权来源和理由。调度器支持优先级、并发限制、超时、重试、取消和失败恢复。

验收：非法能力调用被拒绝；需要审批的节点不会提前执行；任务状态与真实执行一致；重试具备幂等保护。

## 7. Agent Runtime

AgentDefinition 描述角色、目标、输入输出 Schema、可用 Skill/Tool、模型要求、权限范围和版本。AgentRun 记录输入引用、上下文清单、模型调用、工具调用、输出、Token、费用、耗时、状态和错误。

生命周期：创建 → 校验 → 获取上下文 → 执行 → 输出校验 → 结果评估 → 保存运行记录。工具调用必须通过权限检查。失败分类包括可重试、不可重试、需要人工输入、权限拒绝和预算耗尽。

首批 Agent：Director、Creative Analyst、Direction Designer、World Architect、Character Agent、Story Architect、Writer、Continuity Guard（只读）、Impact Analyzer（只出报告）、Memory Updater（只提出更新）、Creative Advisor。

## 8. CIE 上下文智能引擎

上下文分层：
- L1 Static Core：作品核心规则、稳定约束。
- L2 Semi-static：人物档案、世界设定、已确认剧情状态。
- L3 Dynamic：当前章节、近期事件、任务进度、相关对话。
- L4 On-demand：研究资料、历史章节、关联事件和专业知识。

编译步骤：确定任务 → 解析所需信息类型 → 检索候选 → 权威性与时效过滤 → 冲突检测 → 相关性排序 → Token 预算分配 → 生成 ContextPackage 与 Manifest。

冲突至少区分：正式设定冲突、版本冲突、角色认知差异、叙述不可靠、有意悬念、待作者裁决。不得把角色不知道的事实作为角色视角已知信息。

验收：每次模型生成可追溯到 Context Manifest；上下文受预算限制；来源与版本可查；冲突不被静默抹平。

## 9. Project State Manager

它是正式数据唯一提交入口。提交流程：接收 Command → 校验 Schema → 校验权限 → 校验版本/并发 → 运行领域规则 → 数据事务 → 创建版本 → 写审计记录 → 写 Outbox 事件 → 失效相关派生缓存。

采用乐观并发控制。需审批的 Proposal 仅可由 Approved 在成功事务后进入 Applied；正式数据、版本、审计、Outbox 与 Applied 原子落库，提交后再失效派生缓存并发布事件。回滚通过创建新版本恢复，不删除历史。失败事务不得留下部分正式写入。Agent 不得绕过 State Manager 修改 Canon 或受保护 Memory。Phase 2–4 可采用最小 Proposal 和审批能力，但不得提供正式写入旁路。

## 10. Memory、Knowledge、Style 与 Experience 治理

统一采用提案与版本治理。Memory 与 Canon 分离；Knowledge 有 Verified、Provisional、Contested、Deprecated 状态；Style 分 Author、Project、Scene/Chapter、Task 四层；Experience 从作者实际选择和修改中提取，长期偏好需多次证据或作者确认。

Creative Advisor 只向作者提供建议，其他 Agent 默认不可见其私有建议；不得直接修改正文、Canon、正式记忆或执行任务。

## 11. 数据库与 API 基线

数据库：SQLite + FTS5；SQLAlchemy 2；Alembic。表按 authors、projects、creative、story、knowledge、runtime、governance、audit 分组。长文本可文件化，数据库保存引用、版本和校验值。

API 路由建议：`/api/v1/health`、`/projects`、`/projects/{id}/blueprints`、`/projects/{id}/characters`、`/projects/{id}/world`、`/projects/{id}/chapters`、`/tasks`、`/agent-runs`、`/proposals`、`/approvals`、`/settings`。

统一错误结构包含 code、message、details、correlation_id。API Schema 应有契约测试。

## 12. 事件与版本

MVP 使用数据库事件表 + Outbox Pattern。事件包含 event_id、aggregate_type、aggregate_id、project_id、event_type、payload_version、occurred_at、correlation_id。版本至少覆盖 Document、Domain、Canon、Memory、Context、Workflow。

## 13. 测试与验收

- Unit：领域规则、权限判断、上下文排序、状态机。
- Integration：数据库事务、文件存储、Model Gateway、API。
- Workflow：完整创作闭环。
- Contract：API、Agent、Skill、Tool Schema。
- Security：Project 隔离、权限越权、工具调用边界。
- Quality：人物一致性、设定一致性、风格符合度和作者验收。

端到端验收：创建作品 → 输入想法 → 方向提案 → 作者确认 → 建立设定 → 创建章节任务 → CIE 编译 → Writer 生成草稿 → 保存版本 → 连贯性检查 → 提交审批 → 作者确认 → Project State Manager 写入 Canon。

## 14. 不可由 AI Coding Agent 擅自改变的事项

- 七层架构与核心领域边界。
- Project 隔离边界。
- Agent 不得直接写入 Canon。
- Proposal 审批机制。
- Memory 与 Canon 分离。
- Creative Advisor 输出隔离。
- 自主权与操作权限分离。
- 第三方 Agent 框架不得成为核心领域依赖。
- 未经批准不得引入云同步。
- 不得静默降低质量门槛。

## 15. 暂行决策

单用户优先；本地优先；模块化单体；SQLite + FTS5；DAG 任务依赖；数据库事件表 + Outbox；基础规则排序 + 检索用于 CIE；先完成一个模型 Provider；先实现基础任务队列；先用基础质量检查与作者验收。

## 16. 工程启动顺序

Phase 0 工程规范与环境；Phase 1 桌面/后端基础；Phase 2 Project Domain；Phase 3 Creative Engine；Phase 4 Story Domain；Phase 5 Model Gateway、Runtime、CIE、Writer；Phase 6 Proposal 与正式提交；Phase 7 质量、预算、Command Center 与发布验收。
