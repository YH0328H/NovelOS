# NovelOS Phase 2 首批工程验收

2026-11-20 · **P2-00～P2-02 实现与本机验证通过，待负责人及总体架构顾问验收。** 不代表 Phase 2 全部验收，也不授权下一批。

| 工作包 | 交付 |
|---|---|
| P2-00 | [命令分类与权限矩阵](../development/PHASE_2_COMMAND_PERMISSIONS.md)。分类涵盖普通管理、受保护及待定；实现范围是建作品、查/改普通作品和分支名称。 |
| P2-01 | [身份验证报告](PHASE_2_P2_01_LOCAL_IDENTITY_REPORT.md)。显式合成验收宿主和短期会话；读/写独立、来源及凭据校验、默认不注册路由。 |
| P2-02 | [隔离验收报告](PHASE_2_P2_02_PROJECT_ISOLATION_REPORT.md)、[迁移恢复报告](PHASE_2_PROJECT_DATABASE_RECOVERY_REPORT.md)。Author/Project/Branch、作用域服务、事务内版本/审计/Outbox 与 SQLite 负例。 |
| Design 并行 | [品牌槽位与交付](../development/PHASE_2_BRAND_ASSET_HANDOFF.md)。内置 `N` 占位、可审核的本地 PNG 版本与 SHA-256、加载失败回退；未装 3D/新依赖、没有正式素材。 |

## 实际验证

| 运行项 | 结果 |
|---|---|
| `python -m pytest tests/test_project_command_policy.py -q` | P2-00 定向 `2 passed`，退出 `0`。 |
| `python -m pytest tests/test_project_identity.py tests/test_request_boundary.py -q` | P2-01 定向 `10 passed`，退出 `0`。 |
| `python -m pytest tests/test_project_domain_acceptance.py tests/test_database.py -q --basetemp <isolated>` | 首轮 P2-02 定向 `10 passed`，退出 `0`；随后增加迁移失败及真实 HTTP 烟测。 |
| `python -m pytest -q --basetemp <isolated>` | 最终 `28 passed`，退出 `0`；保留 Starlette 既有 `httpx` 测试客户端弃用警告。本机临时 HTTP 测试已清理。 |
| `python -m ruff check novelos_api tests migrations`、`ruff format --check ...`、`mypy novelos_api tests migrations` | 最终均退出 `0`（27 个文件）；中途导入、格式和 `_env_file` 类型问题已修复。 |
| `npm run lint`、`format:check`、`type-check`、`test`、`contracts:check`、`build` | 各退出 `0`；Node 24.22.3，前端 4 项；共享契约无漂移，Vite 构建通过。PNG 测试为合成首部和校验逻辑，不替代真实图片解码。 |

## 变更地图与基线

- 后端：`novelos_api/project_domain/`、`api/v1/project_identity.py`、`api/v1/project_acceptance.py`、结构化错误码；不修改默认应用工厂的路由注册。
- 迁移：`migrations/versions/0002_project_domain.py`、`migrations/env.py`；测试 `test_project_command_policy.py`、`test_project_identity.py`、`test_project_domain_acceptance.py` 及 Phase 1 空迁移回归。
- 桌面：`brand-asset.ts`、`brand-assets.json`、`App.tsx`、构建检查器和素材测试；未触碰 Rust、依赖锁、工作区路由或正式共享契约。
- 在独立 `codex/phase2-project-foundation`，从 `develop` 基线 `e9309bec96c0217c4b65e83a386ed5eff84caf25` 分出。开始时本机跟踪 `origin/develop` 同 SHA；`git ls-remote --symref origin` 当次低速超时退出 `128`，**实时远端待验证**，不等同于备份失败。原两份未提交报告及七份评估报告保留；无 commit、push、fetch、安装或真实数据变更。

## 停止点与待决事项

**等待验收**。未启动正式 Project 写 API、桌面凭据引导、2D 工作区、Branch 管理或人审联动。下一批先批准受信任宿主的凭据引导和项目数据目录，才可以开放正式写路由；受保护内容仍遵循 ADR-001。建议补真实 WebView2（身份、键盘、失败路径、素材替换）、干净 Windows、生产安装及本机信任模型审查。本轮没有运行这些检查，未新增 ADR 或改变既定架构。
