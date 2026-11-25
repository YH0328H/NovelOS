# Phase 2 第二批交付报告：正式作品命令与 2D 工作区

日期：2026-11-20。状态：**普通作品闭环已实现并通过内部验证；本批不申请完整阶段验收。** 本次负责人授权提供有条件 Gate C，历史审查材料保留原状；它不是生产运行时验收。

## 实施范围与架构决定

| 事项 | 已实现与边界 | 取舍 |
|---|---|---|
| 桌面业务接口 | `desktop_identity` 的 `workspace` 动作绑定可信 Tauri 本地 WebView 与真实窗口标签。会话材料只在宿主和后台私有管道；前端只发送严格白名单请求。后台从会话取得作者、区分读写权限，再校验作品与分支实际归属。续期不会提升权限。两窗同属一位作者时，对同作者作品有相同业务范围，但会话彼此独立。 | 复用已审查的管道，不增加 HTTP 写入口、CORS、前端令牌或 Agent 写身份。生产 ACL、签名和打包仍待独立验证。 |
| 状态管理器 | 创建和改名作品、建空分支和改名、保存普通草稿、创建快照、查询历史、把旧草稿恢复为新版本。每个修改携带命令 UUID；版本型命令要求基准版本。SQLite 先保留写锁再检验归属、幂等及并发。相同 UUID 和参数重放返回原回执，不同参数冲突。元数据版本、普通修订、审计和 Outbox 在各自命令的同一事务中提交。 | 普通修订不是正式 Canon 版本。复用 `0003_ordinary_storage`、已有复合外键及事务；不新增外部文件双写。保留元数据与草稿各自的版本序列。 |
| 作者路径 | 在已有桌面身份档案下用 `authors/<author-uuid>/projects.sqlite3`，新档案在同级临时目录初始化到 `0003_ordinary_storage` 后发布；既有目录只验证架构和唯一作者，不原地迁移。正文以 UTF-8 和摘要保存在 SQLite。 | 普通草稿每版最多 256 KiB，一分支一个工作草稿。存储可容纳已有普通素材；素材浏览仅列当前分支的素材 ID、最新版本和 SHA-256，不提供导入、内容预览或跨分支继承。 |
| 恢复 | 复用 Gate B 离线一致性快照、分块 SHA-256、增量复用、SQLite 完整性/外键/修订摘要检查。恢复发布到新目录，当前工作库不切换、不覆盖。普通历史恢复与灾难恢复是两个不同操作。 | 不将离线恢复暴露给工作区前端；切换正式目录须有受控操作流程。未迁移任何真实数据。 |
| 2D 工作区 | 在现有「作品项目」接入作品库、作品和分支管理、编辑器、历史/对比/恢复和只读素材列表。冲突时保留编辑，允许先查看磁盘版本，再明确采用新基准。注销后隐藏作品数据。沿用品牌占位及交付校验，不依赖 Design 新素材。 | 维持现有导航和资源边界。审批中心是状态入口，不是可操作的提案队列。 |

### 权限和契约更新

- 项目级命令：`project.list/create/rename`、`branch.list/create`；分支级命令：`branch.rename`、`draft.current/read/history/save/snapshot/restore`、`asset.list`。恢复在界面需确认，并在后端校验当前版本和来源属于同一分支。修改记审计，读取不暴露草稿日志。正式 HTTP OpenAPI 不变；私有 IPC 类型在 `packages/shared-types/desktop-workspace.ts`。
- 不在白名单：Canon、受保护 Memory、永久删除、危险批量覆盖、合并和覆盖式灾难恢复。最小审批还缺可固定的受保护目标、变更 Schema、基准版本和 Proposal 生命周期；没有真实待审对象时，不把普通草稿快照当审批，不添加绕过 ADR-001 的入口。建议先定这些契约，再接入 Submitted / Reviewing / Approved / Rejected / Deferred；Applied 必须由单独的正式提交事务产生。
- 新建分支不复制正文；普通历史列表每页 50。作品、分支和素材列表当前每次上限 500，后续需要可见分页。草稿保持完整版本，尚无自动清理或留存策略。

## 验证与复现

| 分类 | 命令或方式 | 结果 |
|---|---|---|
| 合成数据，真实 Python/SQLite | `python -m pytest -q --basetemp ../../.cache/p2-formal-final-123`（后端目录，已装虚拟环境） | 退出 0；35 通过。覆盖窗口凭据错配和伪造、只读续期后不能写、历史和分支隔离、受保护命令拒绝、幂等、并发、失败回滚、备份新目录恢复。已知 1 个 Starlette/TestClient 弃用警告。 |
| 故障注入，真实 SQLite | 临时触发器拒绝写 Outbox；`PRAGMA max_page_count` 将库容量限制为现有页数 | 两种故障均无新草稿版本和审计记录。容量用例为实际 SQLite `FULL`，不是把 Windows 系统盘写满。 |
| 静态与契约 | `ruff check novelos_api tests`、`mypy novelos_api`、`npm run lint`、`npm run contracts:check`、`cargo fmt --check`、`cargo clippy --offline --locked --features custom-protocol -- -D warnings` | 均退出 0。HTTP 契约仍匹配；私有协议由共享类型和运行测试覆盖。 |
| 前端构建与测试 | `npm run build`、`npm test` | 均退出 0；4 项 Node 测试通过，包含原有品牌占位、资源校验和本地能力配置。 |
| Windows 实机，合成档案 | `cargo build --offline --locked --features custom-protocol`，`node apps/desktop/scripts/smoke-desktop-identity.mjs --workspace` | 退出 0。真实 WebView2 操作创建作品、空分支、切换分支、保存、快照、历史对比、恢复到新版本。两窗口各需会话；注销隐藏内容；重启保留新旧版本。使用自动化操作真实界面和确认框，不替换业务后端。 |
| Windows 实机，合成身份 | `node apps/desktop/scripts/smoke-desktop-identity.mjs` | 退出 0。两个真实 WebView2 窗口验证续期、单窗注销、重启及测试连接关闭。 |

## 文件与工程保护

- 后端：`novelos_api/desktop_identity.py`、新增 `novelos_api/desktop_workspace.py`、`project_domain/{model,service,sqlite_store}.py`；新增 `tests/test_desktop_workspace.py`（均在 `apps/backend` 下）。
- 桌面端：`apps/desktop/src-tauri/src/identity.rs`、`apps/desktop/src/{App,Workspace}.tsx`、`apps/desktop/src/{workspace-api.ts,styles.css}`、`apps/desktop/scripts/smoke-desktop-identity.mjs`；共享契约 `packages/shared-types/desktop-workspace.ts`。
- 隔离分支 `codex/phase2-project-foundation`，`HEAD` 和本地 `develop` 均为 `e9309bec96c0217c4b65e83a386ed5eff84caf25`；缓存 `origin/develop` 同值。实时 GitHub 缺少认证，未验证。无提交、暂存、推送、合并或发布；工作区含前序和本批未提交内容。兼容矩阵和签收归档报告的 SHA-256 与实施前一致。

## 四态结论与下一步

- **已完成**：普通项目写入 IPC、普通草稿版本与非覆盖式历史恢复、作品和分支基础界面、只读素材入口、审计和幂等记录。
- **已验证**：内部合成环境中的权限、事务、容量、迁移与新目录恢复；Windows WebView2 普通创作端到端与正常关闭后重启。
- **待验证**：签名发行包和捆绑 Python/迁移资源的 ACL 与完整性，真实部署运行时，突然断电/宿主强制终止、真实设备剩余空间耗尽，生产数据目录迁移和受控恢复切换。真实作者数据未用于验证。正式 Design 资源待交付后核对格式、尺寸、版本、SHA-256 和回退；不阻塞普通项目工作。
- **未完成**：可操作的 Approval Center 和受保护 Proposal 业务；Canon/Memory 无写入口；素材导入与预览不在已实现列表范围。建议总体架构顾问先审查提案目标合同、生产宿主身份交付及恢复发布流程，再决定完整批次验收。
