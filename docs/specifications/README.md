# NovelOS 项目规范索引

## 阅读顺序与职责

统一顺序为 **04 → 05 → 01 → 06 → 02 → 03**，不要按文件编号排序。完整阅读与任务相关的规范文档；02、03 按任务需要查阅，不必一次性展开参考资料。06 §3 是资料清单，不另定阅读顺序。

| 顺序 | 文档 | 职责 |
|---|---|---|
| 1 | [04 完整系统设计](04_NOVELOS_COMPLETE_SYSTEM_DESIGN_V1.md) | 核心系统设计：产品定位、七层架构、系统边界与治理原则。 |
| 2 | [05 核心子系统详设](05_NOVELOS_CORE_SUBSYSTEM_DETAILED_DESIGN_V1.md) | 核心子系统设计：把 04 落到模块职责、数据契约、状态、接口与验收。 |
| 3 | [01 工程实施总方案](01_NOVELOS_ENGINEERING_IMPLEMENTATION_PLAN_V1.md) | 工程实施方案：MVP 范围、技术基线、目录、实施路线与验收原则。 |
| 4 | [06 开发任务书](06_NOVELOS_AI_CODING_AGENT_DEVELOPMENT_TASKBOOK_V1.md) | 阶段开发任务：按阶段实施、验收与交付；任务清单不代表当前授权或完成状态。 |
| 5 | [02 工程与技术参考附录](02_NOVELOS_ENGINEERING_REFERENCE_APPENDIX_V1.md) | 技术参考资料：工程实践、技术候选与采用分级。 |
| 6 | [03 前沿理论与技术资料索引](03_NOVELOS_FRONTIER_THEORY_AND_TECHNICAL_INDEX_V1.md) | 技术参考资料：研究主题、证据分级、技术雷达与研究转化。 |

## 规范效力与交叉引用

- 规范以 **04 → 05 → 01 → 06** 为优先级。[ADR](../architecture/decisions/) 仅在已批准范围内修订核心规范；候选决策及 02/03 中的建议不能覆盖规范，也不自动授权采用依赖。发现冲突先记录证据、影响和替代方案，暂停相关实现并交作者裁决。
- 审批与正式写入：对照 04 §12、05 §2/§9、01 §6 和 06 Phase 2–4 / Phase 6，遵循 [ADR-001](../architecture/decisions/ADR-001-APPROVAL-AND-COMMIT-ORDER.md)。
- 空间入口与渲染：01 §10 的专业工作区与 04 §13 的首页及页面目录互补；入口见 [ADR-002](../architecture/decisions/ADR-002-SPATIAL-NEURAL-INTERFACE.md)，混合渲染与候选库验证见 [ADR-003](../architecture/decisions/ADR-003-FRONTEND-RENDERING-ARCHITECTURE.md)。
- 实施前核对[工程规范](../development/ENGINEERING_STANDARDS.md)、[当前验收报告](../reports/NOVELOS_PHASE_0_FINAL_READINESS_REPORT.md)、实际 Git 状态和相关模块。报告用于核实进度和证据，不替代作者授权。
