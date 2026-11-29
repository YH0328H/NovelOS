# NovelOS 项目规范索引

> 已清理过时的 V1.0 历史计划/附录/旧任务书（原 01/02/03/06/07），当前统一收敛为以下 **3 份权威文档**。

## 阅读顺序与职责

| 顺序 | 文档 | 职责 |
|---|---|---|
| 1 | [04 完整系统设计](04_NOVELOS_COMPLETE_SYSTEM_DESIGN_V1.md) | 系统定位、七层架构、本地优先与不可变治理红线（Draft / Proposal / Canon / Memory 分离）。 |
| 2 | [05 核心子系统详设](05_NOVELOS_CORE_SUBSYSTEM_DETAILED_DESIGN_V1.md) | 核心子系统职责、数据契约、审批状态机与隔离边界。 |
| 3 | [08 v2.1/v2.2 全量整合调研与任务拆分书](08_NOVELOS_V2_1_BENCHMARK_AND_TASK_BREAKDOWN.md) | **当前唯一活跃任务书**：对齐 `v2.0.0` 基线、整合 29 个标杆调研结论，拆分 M1–M3 共 18 个原子开发任务。 |

## 规范效力与交叉引用

- 不可变红线以 **04 → 05** 为准，当前工程迭代与验收以 **08** 为准。[ADR](../architecture/decisions/) 仅在已批准范围内修订核心规范。
- 审批与正式写入遵循 [ADR-001](../architecture/decisions/ADR-001-APPROVAL-AND-COMMIT-ORDER.md)（`Approved != Applied`，不得绕过 `ProjectStateManager`）。
- 空间入口与 2D 等价视图见 [ADR-002](../architecture/decisions/ADR-002-SPATIAL-NEURAL-INTERFACE.md) 与 [ADR-003](../architecture/decisions/ADR-003-FRONTEND-RENDERING-ARCHITECTURE.md)。
- 实施前核对 [工程规范](../development/ENGINEERING_STANDARDS.md)、[统一设计规范](../design/NOVELOS_DESIGN_SYSTEM_AND_UX_SPEC.md) 与当前 Git 状态。
