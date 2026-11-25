# NovelOS Phase 0 工程检查报告：正式启动修订

**2026-11-19。** 本文更新[上轮工程检查原档](../NOVELOS_PHASE_0_ENGINEERING_INSPECTION_REPORT.md)，原档保留以便追溯。当前是已授权的启动准备，不是 Phase 0 通过或 Phase 1 开发。

| 检查 | 当前结果 |
|---|---|
| 项目结构 | 保留 `apps/desktop`、`apps/backend`、`packages/shared-types` 和全部已有源码；没有重建项目。新增 `docs/design`、`docs/architecture/decisions`、`docs/development`、`docs/reports`。Git `main` 初始快照为 `009f910b8e6ee62adefe3a6aa18b4be50d100f74`，包含 27 个原始 Starter 文件；上轮报告不混入该快照。本轮准备在 `develop`。 |
| 代码与技术栈 | React/TS/Vite 静态入口、FastAPI `/` 与 `/health` 保持原行为；共享类型仍是占位说明。已去掉 React 插件浮动版本，固定 Node/npm/Python 及 web 依赖组合，生成前后端锁；查明以前端 `latest` 无法匹配 Vite 6。 |
| 差距 | 无桌面 Tauri、SQLAlchemy/Alembic 集成、OpenAPI 类型同步、真正的前后端健康请求，无业务领域、模型、正式写入和可视化工作流。Phase 0 为配置检查，Phase 1 为桌面/API/数据库基础，不扩大范围。|
| 环境 | 盘点硬件、工具和网络；已验证现有备用 npm/Python 与 SQLite 探针；目标 Python、uv、Tauri 工具链与项目依赖未安装。详情见[环境审计](NOVELOS_DEVELOPMENT_ENVIRONMENT_AUDIT_V1.md)和[兼容矩阵](NOVELOS_DEPENDENCY_COMPATIBILITY_MATRIX_V1.md)。 |
| 工程任务 | 已规范分支、README、AGENTS、环境模板、代码检查/测试入口；前端有静态冒烟，日志和错误为规范，运行时及 4xx/500 测试仍待实现。安装与运行见[方案](../development/SETUP_WINDOWS.md)。 |

## 冲突与后续决定

| 事项 | 处理 |
|---|---|
| 05 §2 审批位置、04 §12 分支语义；Phase 2–4 早期治理 | 已按 [ADR-001](../architecture/decisions/ADR-001-APPROVAL-AND-COMMIT-ORDER.md) 修订 04/05/06。只有 `Approved` 经成功事务进入 `Applied`，禁止 Agent 旁路；早期可用最小审批。Phase 2 需明确首批命令分类。 |
| 首页与三栏的职责 | 已按 [ADR-002](../architecture/decisions/ADR-002-SPATIAL-NEURAL-INTERFACE.md) 同步 01/04：空间首页做发现，三栏做专业操作。四份设计齐全，[混合渲染](../architecture/decisions/ADR-003-FRONTEND-RENDERING-ARCHITECTURE.md) 原则批准，3D 库尚待 WebView2 实测。 |
| README 的 ORM/迁移时点；健康契约 | README 已同步到 Phase 1。当前 `/health` 保持，05 §11 的版本路由及别名策略留 Phase 1，以契约测试为准。 |
| Phase 3 真实生成依赖；发布验收 | Phase 3 的离线验证或最薄模型契约需该阶段获批，不直连 SDK；01 的打包门槛保留在发布阶段。 |
| 本地数据 / 联通 / 安全 | 相对数据路径、loopback 生命周期与访问控制需 Phase 1 确认；WAL/FTS5 已探测随附库，目标解释器、中文检索与 WebView2 未验证。 |

下一闸门：批准安装清单 A 后，验证锁定安装、各检查命令、前后端启动及联通条件、日志错误契约和最终 Git 状态。参见[验收状态](NOVELOS_PHASE_0_FINAL_READINESS_REPORT.md)。
