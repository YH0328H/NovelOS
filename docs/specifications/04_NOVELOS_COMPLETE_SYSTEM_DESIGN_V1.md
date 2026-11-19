# NovelOS 完整系统设计文档 V1.0

## 1. 系统愿景

NovelOS 是以作者为中心的 AI 原生长篇小说创作生态。系统将作者、作品、知识、智能、创作、经验风格、成果和运行治理组织为相互协作但边界清晰的领域。平台应让 AI 能够理解创作目标、研究必要知识、规划任务、调用专业能力、生成与审查内容，同时让作者始终掌握作品主权。

## 2. 设计原则

- 作者主权：作者拥有作品设定、风格和正式内容的最终决定权。
- 作品隔离：不同作品默认独立，跨作品引用需显式授权。
- 知识可追溯：知识有来源、时效、状态和适用条件。
- 智能可组合：Agent、Skill、Tool、Workflow 可独立配置和组合。
- 运行可视化：所有重要任务可观察、可解释、可干预、可追溯。
- 渐进自主：自主等级与操作权限分开配置。
- 质量成本平衡：以有效成果质量为核心，不单纯追求 Token 最少。

## 3. 八大生态领域

1. 作者生态：身份、目标、偏好、长期创作经验。
2. 作品生态：多作品、分支、世界观、人物、剧情、时间线和章节。
3. 知识生态：基础知识、专业知识、研究资料、证据和知识更新。
4. 智能生态：研究、分析、推理、模拟、评估和专业建议。
5. 创作生态：灵感、规划、写作、修改、审校和协同创作。
6. 经验与风格生态：作者偏好、风格档案、修改经验和长期演进。
7. 成果生态：正文、设定集、报告、导出和归档。
8. 运行与治理生态：Agent、模型、工作流、上下文、缓存、预算、权限和审批。

## 4. 七层系统架构

### L1 Foundation Infrastructure
文件存储、数据库、索引、版本、备份、安全和权限。

### L2 Knowledge Infrastructure
统一知识底座、专业知识库、知识图谱、作品知识、Research Library。

### L3 Intelligence Infrastructure
Research、Domain Intelligence、Narrative Intelligence、Literary Intelligence、World Simulation、Reasoning、Evaluation。

### L4 Runtime Infrastructure
Agent Runtime、Workflow Engine、CIE、Memory Engine、Cache Manager、Model Gateway、Task Scheduler、State Manager。

### L5 Creative Orchestration
Creative Engine、作品管理、构思、人物与世界构建、剧情规划、章节任务、修改和审批。

### L6 Output & Delivery
小说正文、章节、人物档案、世界设定、研究报告、分析报告和成果导出。

### L7 Experience
桌面工作台、编辑器、Command Center、研究中心、Agent 中心、配置与扩展界面。

横向治理包括安全、权限、质量、成本、可观测性、版本追踪和人工审批。

## 5. 控制平面、执行平面与资源平面

- **Control Plane**：Central Orchestrator、Intent Router、Planning Engine、Policy Engine、Scheduler、State Coordinator、Context Coordinator、Feedback Controller。
- **Execution Plane**：研究、分析、推理、模拟、写作、检索、评估等实际任务。
- **Resource Plane**：模型、知识库、Agent、Skill、Tool、Workflow、外部服务和文件资源。

Central Orchestrator 是全局协调中枢，不替代底层专业引擎，也不是无边界的超级 Agent。

## 6. 中控与可视化指挥中心

Central Orchestrator 负责识别目标、选择能力、规划 DAG、检查权限、调度执行、管理状态和反馈调整。NovelOS Command Center 是其可视化操作界面，提供全局、任务和专业三种视图。

Command Center 面板：全局总览、任务中心、Agent 监控、工作流监控、能力调度、上下文监控、自主权控制、成本与质量。用户可查看节点输入输出、执行者、理由、资源消耗、异常和后续动作，并可在权限范围内暂停、恢复、取消或审批。

## 7. 自主权与权限

自主等级：
- L1 辅助：分析和建议，不主动正式修改。
- L2 协作：执行普通任务，重要操作审批。
- L3 自主：自主拆分、调度、检查和调整，高影响变更审批。
- L4 托管：在明确授权范围内持续推进、处理常规决策和失败恢复，关键节点汇报。

自主权决定 AI 可以主动做多少决策；权限决定实际可执行的操作。权限按研究、分析、执行、修改、提交、正式写入分级。全局、作者、作品、工作流、Agent、任务可配置，并有明确继承和覆盖规则。安全、数据隔离、Canon 变更和作者明确禁止事项始终受约束。

## 8. 统一配置与扩展生态

Configuration Center 管理模型、Agent、风格、知识库、CIE、Memory、缓存、预算、Workflow 和工具权限。Extension Center 管理 Agent、Skill、Tool、Knowledge Pack、Workflow Pack、Model Provider、MCP Server 和连接器。Custom Builder 支持用户自定义能力。Integration & Capability Registry 负责注册、描述、兼容性、权限、调度和版本。

## 9. 知识系统

统一知识底座 + 专业领域知识库 + 专业能力模块 + Agent 动态调用。知识生命周期：获取、理解、验证、运用、更新。状态包括 Verified、Provisional、Contested、Deprecated。Research Library 保存来源、作者、标题、URL、发布时间、访问时间、证据摘录和可信度。研究成果不自动写入作品 Canon。

Knowledge Evolution Engine 可发现知识缺口、冲突和过时信息，提出新增、修正、合并、拆分或废弃提案。低风险元数据可自动维护；核心专业知识变更需验证或审批。

## 10. 创作与风格经验系统

Creative Experience Engine 从作者修改、选择、反馈和决策中提取经验。Creative Style Engine 管理风格档案。风格层级：Author Style、Project Style、Scene/Chapter Style、Task Style，支持继承、覆盖和组合。

提供作者主导型与协同演进型两种模式。单次修改不直接推断长期偏好；作者可查看、编辑、冻结和回退风格档案。项目风格可以有意偏离作者常规风格。

## 11. 任务、预算、Token 与质量

Task Budget Manager 管理 Token、费用、时间和最低质量要求。普通模式只暴露四项：Token 上限、费用上限、执行时间、最低质量要求；提供质量优先、均衡、成本优先三种预设。高级模式才显示模型、Agent 调用次数、上下文规模等细节。

多层预算：全局、作品、任务。并行任务由调度器预留资源并处理优先级，避免局部未超限而全局超限。达到限制时按设置自动优化、请求授权或暂停。

Resource Optimization Engine 提出模型路由、检索复用、上下文裁剪和缓存策略。Quality Evaluation Engine 评估优化是否损害成果。质量指标按写作、研究、人物、世界、剧情等任务类型分别定义。

## 12. 数据与版本治理

正式数据经 Project State Manager 提交。支持 Document、Domain、Canon、Memory、Context、Workflow 版本。Proposal 审核路径为 Draft → Submitted → Reviewing；Reviewing 可进入 Approved、Rejected 或 Deferred。只有 Approved 能经授权的 Project State Manager 成功正式提交后进入 Applied；拒绝、暂缓不得直接应用。所有正式变更写入审计记录，保留变更前后版本和来源。规则见 [ADR-001](../architecture/decisions/ADR-001-APPROVAL-AND-COMMIT-ORDER.md)。

## 13. UI 信息架构

Home、Projects、Creative Studio、Writing Studio、Story Studio、World Bible、Character Studio、Timeline、Research Center、Agent Center、Creative Advisor、Memory Center、Approval Center、Command Center、Configuration Center、Extension Center、Settings。

Home 采用 Spatial Neural Interface，五个视觉分区用于发现和导航，不替代八大生态、七层架构、专业工作区或 Command Center。关系与状态来自授权后的业务数据，2D 保持同等导航和操作入口。见 [ADR-002](../architecture/decisions/ADR-002-SPATIAL-NEURAL-INTERFACE.md) 与 [布局规范](../design/NOVELOS_SPATIAL_INTERFACE_DESIGN_V1.md)。

## 14. MVP 范围与演进

MVP 聚焦单用户、本地优先、多作品隔离、创意方向确认、基础设定管理、CIE、单 Provider、Writer、版本、Proposal 审批和基础可观测性。后续再引入复杂知识图谱、云同步、团队协作、分布式工作流和更高级的专业 Agent。
