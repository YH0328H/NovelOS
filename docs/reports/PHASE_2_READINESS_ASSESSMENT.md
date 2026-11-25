# NovelOS Phase 2 工程就绪评估

2026-11-20 · WP-02 / WP-05 · 只评估，未启动

**判断：Phase 1 骨架足以支撑受限的 Project Domain 实施，当前不满足正式开工条件。** 还缺负责人授权、首批命令分类和可信本机写入边界的确认。远端实时状态待验证；Design 正式素材不阻塞。

依据：[规范索引](../specifications/README.md) 04 → 05 → 01 → 06，[任务书 §7](../specifications/06_NOVELOS_AI_CODING_AGENT_DEVELOPMENT_TASKBOOK_V1.md#7-phase-2project-domain)、ADR-001/002/003、[工程规范](../development/ENGINEERING_STANDARDS.md)和[基线复核](PHASE_1_BASELINE_REVIEW.md)。02/03 是候选参考，不构成新增依赖授权。下表「已验证」为静态检查，不等同于运行验证。

| 架构 | 已实现 / 已验证的基础 | 未实现、Phase 2 取舍及风险 |
|---|---|---|
| L1 Foundation | `novelos_api/core/database.py` 验证 SQLite URL、打开外键、关闭引擎；`0001_foundation.py` 是空修订。 | **未实现**业务表、项目路径治理、业务备份恢复、索引。补作品 schema、隔离样本和迁移演练；默认相对 DB 路径不等于规范的数据根，不假定 WAL 已启用。 |
| L2 Knowledge | **未实现**知识仓、来源/状态、检索接口。 | 作品目录先限定范围做普通过滤；完整知识库、Research Library、中文 FTS5 召回、图谱与向量不进 Phase 2 验收。 |
| L3 Intelligence | **未实现**研究、专业/叙事/文学分析、模拟和评估。 | Phase 2 不调模型、不加入研究执行接口，不用假结果表示能力上线。 |
| L4 Runtime | `main.py`、`core/request_boundary.py` 有应用生命周期、请求日志与错误边界，不是 Agent Runtime。 | **未实现** State Manager、Gateway、Agent、Workflow、CIE、Memory、Cache、Scheduler。先做最小 State Manager；如批准纳入受保护动作，审批链为前置；其余后置。 |
| L5 Creative Orchestration | 前端有作品导航占位；共享 OpenAPI 为系统基础服务。 | **未实现** Author/Project/Branch、作品管理与创作编排。Phase 2 实现创建、列出/查看、编辑、归档、切换和重启恢复；Blueprint/Intent 与故事实体归 Phase 3/4。 |
| L6 Output & Delivery | **未实现**章节、设定、研究成果和导出。 | 不把列表响应、数据库备份或演示内容当作品导出；后续以授权快照和版本为交付源。 |
| L7 Experience | `App.tsx` 有 2D 导航与健康反馈；Tauri 配置 capability 为空、开发和生产 CSP 分开、bundle 关闭。 | **未实现**真实工作区、空间数据入口、编辑器和 Command Center。先完成 2D 正常与失败路径；3D 仅评估，不作为作品闭环前置。 |
| 横向治理 | 本机开发来源白名单、GET CORS、关联日志、统一错误、OpenAPI/TS 同步。 | **未实现**业务权限、跨作品/分支拒绝、业务审计/版本/Outbox、费用和质量策略。CORS 不是鉴权；请求 ID 或前端当前选项均不是可信权限。 |

**需要审批**：确认首批命令、作者身份及本机写请求凭证、数据根和迁移限制；投入生产模式、依赖变更、真实项目迁移需另批。**待验证**：开工后先进行锁定基础回归和隔离库迁移验证；远端证据见基线复核。**建议**：首批只授权 P2-00～P2-02；隔离和事务验证有证据后再扩展。Design 可并行准备，不阻塞开工。
