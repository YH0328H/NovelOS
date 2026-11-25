# NovelOS 工程实施总方案 V1.0

- 文档类型：Engineering Implementation Plan
- 状态：工程基线（MVP）
- 适用对象：产品设计者、架构师、AI Coding Agent、开发与测试人员

## 1. 项目定位

NovelOS 是面向长篇小说创作的 AI 原生创作生态。系统以作者为中心、以作品为载体、以知识为基础、以智能为驱动、以创作为核心，并通过长期经验积累持续演进。它不是简单的文本生成器，而是支持多作品管理、研究、规划、写作、审校、版本治理和作者决策的创作工作环境。

首期采用本地优先、单用户优先、模块化单体架构。架构从第一天保留云端、多用户、外部能力和专业扩展的演进空间，但 MVP 不提前引入分布式复杂度。

## 2. 目标与非目标

### 2.1 MVP 目标
- 建立可运行的桌面端与本地后端。
- 创建、打开、编辑和管理多个独立作品。
- 将模糊创意转化为可由作者确认的创作方向与 Creative Blueprint。
- 管理人物、世界实体、剧情线、章节和叙事事件。
- 通过 Context Intelligence Engine（CIE）为写作任务组装上下文。
- 通过统一 Model Gateway 调用至少一个模型供应商。
- 生成章节草稿，保存版本，并支持作者审阅与确认。
- 建立任务、Agent 运行、Proposal、审计记录和基本成本统计。

### 2.2 MVP 非目标
- 首期不实现多租户 SaaS、团队协作或云同步。
- 不以微服务、Kafka、复杂分布式调度作为起步架构。
- 不允许 Agent 绕过 Project State Manager 直接修改正式 Canon。
- 不将第三方 Agent 框架作为 NovelOS 领域核心。
- 不在未经授权的情况下自动改变作品核心设定或作者风格档案。

## 3. 工程原则
1. 本地优先，云端可扩展。
2. 模型供应商无关，统一通过 Model Gateway。
3. NovelOS 自有领域模型，不被第三方框架绑定。
4. 模块化单体优先，模块边界清晰，未来可拆分。
5. Draft、Proposal、Canon、Memory 分离。
6. AI 输出必须可追溯，正式变更必须可审计、可回滚。
7. 作者意图优先；推断不能伪装成明确要求。
8. 可观察、可解释、可干预、可追溯。
9. 先完成端到端闭环，再扩展 Agent 数量和专业能力。

## 4. 技术基线

| 层 | 首期技术基线 | 说明 |
|---|---|---|
| Desktop | Tauri 2、React、TypeScript、Vite | 桌面工作台；先完成 Web 前端骨架再集成 Tauri |
| UI | Tailwind CSS、shadcn/ui | 统一组件与设计系统 |
| Editor | Tiptap | 富文本章节编辑 |
| Frontend state | Zustand、TanStack Query | 本地 UI 状态与服务端状态分离 |
| Backend | Python 3.12+、FastAPI、Pydantic v2 | 本地 API 服务 |
| ORM / Migration | SQLAlchemy 2、Alembic | 数据访问与迁移 |
| Database | SQLite + FTS5 | MVP 单用户本地数据；检查运行时 SQLite 版本 |
| Vector | 暂缓；预留 pgvector / 本地向量适配 | 先验证检索需求再引入 |
| API | REST + OpenAPI | 长任务后续使用 SSE 推送状态 |
| Agent | 自建轻量 Agent Runtime | LangGraph 等仅作为可替换适配器 |
| Events | 数据库事件表 + Outbox | MVP 不引入消息中间件 |

## 5. 总体分层

1. **Foundation Infrastructure**：文件、数据库、索引、版本、权限、备份。
2. **Knowledge Infrastructure**：统一知识底座、作品知识、专业知识、研究资料。
3. **Intelligence Infrastructure**：研究、推理、叙事分析、评估与专业能力。
4. **Runtime Infrastructure**：Agent Runtime、Workflow、CIE、Memory、Model Gateway、Scheduler、State Manager。
5. **Creative Orchestration**：创作规划、作品管理、人物世界、剧情、章节任务与审批。
6. **Output & Delivery**：正文、设定、研究报告、分析成果和导出。
7. **Experience**：桌面工作台、编辑器、研究中心、Agent 中心与 Command Center。

权限、安全、质量、成本、可观测性和版本追踪作为横向治理能力贯穿各层。

## 6. MVP 最小闭环

创建作品 → 输入模糊创意 → Creative Engine 分析意图 → 生成 2–4 个方向提案 → 作者接受/修改/组合/拒绝/暂存 → 形成 Creative Blueprint 与 Intent Anchors → 建立人物和世界设定 → 创建写作任务 → CIE 编译上下文 → Writer 生成章节草稿 → 作者编辑 → 保存版本 → 连贯性检查 → 作者审批 → 经 Project State Manager 正式提交。

任何推测性内容必须标记为 INFERRED 或 OPEN，不得自动变成作者明确确认的设定。

## 7. 核心领域对象

- Author、Project、Branch
- CreativeBlueprint、IntentAnchor
- Character、CharacterRelationship、WorldEntity
- StoryArc、Chapter、NarrativeEvent、EventParticipant
- KnowledgeRecord、Foreshadowing、FactLedger
- Task、TaskPlan、AgentDefinition、AgentRun
- ContextPackage、Proposal、AuditRecord、DocumentVersion

所有作品数据必须带 Project 归属；跨作品访问默认禁止，除非用户明确配置共享资源。

## 8. 核心运行模块

- **Creative Engine**：理解模糊创意、识别意图、提出方向、形成蓝图。
- **Central Orchestrator**：识别任务、规划 DAG、调度能力、协调状态。
- **Policy Engine**：根据自主等级和权限作出 ALLOW / DENY / REQUIRE_APPROVAL 决策。
- **Agent Runtime**：执行 Agent、Skill、Tool 和 Workflow。
- **CIE**：编译任务所需的固定、动态和按需上下文。
- **Memory Engine**：管理长期记忆提案、版本和确认状态。
- **Project State Manager**：正式数据唯一写入入口，负责校验、事务、版本和事件。
- **Proposal System**：将 AI 建议与正式变更隔离。

## 9. Agent 首批配置

Director、Creative Analyst、Direction Designer、World Architect、Character Agent、Story Architect、Writer、Continuity Guard（只读）、Impact Analyzer（只出报告）、Memory Updater（只提出更新）、Creative Advisor。

Agent 是有目标与职责的执行主体；Skill 是可复用专业能力；Tool 执行具体操作；Workflow 组织步骤。四者不得混为一体。

## 10. 前端工作台

Home 以 Spatial Neural Interface 作为主要发现和导航入口；专业工作区保留三栏桌面工作台：左侧导航与作品切换，中间工作区，右侧上下文/属性/Agent 辅助面板。主要页面：Home、Projects、Creative Studio、Writing Studio、Story Studio、World Bible、Character Studio、Timeline、Agent Center、Creative Advisor、Memory Center、Approval Center、Command Center、Settings；完整目录见 04 §13。混合渲染不改变领域边界，候选库以 [ADR-003](../architecture/decisions/ADR-003-FRONTEND-RENDERING-ARCHITECTURE.md) 的实测为门槛。

## 11. 目录建议

```text
novelos/
  apps/
    desktop/
    backend/
  packages/
    shared-types/
    api-contracts/
    ui-components/
  docs/
    specifications/
    reference/
  scripts/
```

## 12. 开发阶段

- Phase 0：仓库、环境、规范、CI 基础、依赖锁定。
- Phase 1：桌面壳、FastAPI、配置、日志、数据库、迁移、健康检查。
- Phase 2：Project Domain、作品 CRUD、隔离与版本基础。
- Phase 3：Creative Engine、意图分类、方向提案、Blueprint。
- Phase 4：人物/世界/剧情基础领域模型与管理界面。
- Phase 5：Model Gateway、Agent Runtime、CIE、Writer。
- Phase 6：Proposal、审批、Canon 提交、审计与回滚。
- Phase 7：质量评估、成本统计、Command Center 与打包验收。

## 13. 验收原则

每个阶段必须有可运行产物、自动化测试、人工验收步骤和已知限制记录。不得以“代码已生成”代替“功能已验证”。对未安装依赖、未执行测试、未完成打包的内容必须明确标注。
