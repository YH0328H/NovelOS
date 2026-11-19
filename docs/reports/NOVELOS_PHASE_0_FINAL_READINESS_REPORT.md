# NovelOS Phase 0 最终工程准备验收报告

**2026-11-19｜结论：未通过，等待安装与项目依赖授权。** 已完成本轮授权范围内的准备；本报告中的未执行项目不视为通过。未修改 Starter 的应用行为，未开始 Phase 1，未装任何系统软件或项目依赖，未改 PATH、注册表或系统级配置。

## 交付与阶段

| 阶段 | 截至本轮状态 |
|---|---|
| 0-A 项目检查 | 完成：六份正式规范、README、前次报告、现有代码和 Git 初始状态均核对。[工程检查修订](NOVELOS_PHASE_0_ENGINEERING_INSPECTION_REPORT.md)。 |
| 0-B 环境盘点 | 完成盘点和安装方案，不等于工具齐备。[环境审计](NOVELOS_DEVELOPMENT_ENVIRONMENT_AUDIT_V1.md)和[兼容矩阵](NOVELOS_DEPENDENCY_COMPATIBILITY_MATRIX_V1.md)。 |
| 0-C 决策和设计 | ADR-001 审批顺序与 State Manager 边界、ADR-002 空间入口均已批准并同步规范。ADR-003 混合及 2D 回落原则批准；Three.js/R3F 仍是候选。四份设计交付：视觉、空间布局、交互、资产；没有 UI/模型/3D 原型安装或实测。[文档索引](../README.md)。 |
| 0-D 工程基线 | 本地 Git `main` 原始 27 文件快照 `009f910b8e6ee62adefe3a6aa18b4be50d100f74`；准备工作在 `develop`，`feature/*` 和 `fix/*` 约定已文档化，无远端或推送。README、AGENTS、忽略规则、占位模板、测试/格式/日志/错误/版本规范和启动指南已提交准备。双锁已解析；干净安装、运行时错误关联和 CI 未验证。 |
| 0-E 安装 | 暂停。已存在的非项目工具：Git、PowerShell、Node `24.22.3`、备用 npm `11.19.1`、随附 Python `3.12.14`/pip `26.2.2`，以及有可执行文件线索的 WebView2。不在本轮安装。缺项目独立环境、目标 CPython `3.12.16`、uv 与项目包；Rust/Cargo、MSVC 和 Windows SDK 为 Phase 1 先决。 |
| 0-F 工程实跑 | 部分静态验证完成；未运行目标环境安装验证、应用测试/构建、服务和 HTTP 联通，未验收。 |

## 真实验证记录

| 结果 | 证据及限制 |
|---|---|
| 通过 | `node --test apps/desktop/test/starter.test.mjs` 和现有 npm 执行 `npm test` 各 1/1。测试只校核 HTML/React 入口文件，不证明 React 或 Vite 浏览器运行。`node --check` 与前端 JSON 解析成功。 |
| 通过 | Python `compile()` 验证 8 个 `.py` 的语法；未导入使用外部依赖的 API。随附 SQLite `3.53.1` 通过内存 FTS5 查询，临时本地文件 WAL 模式第二连接读取通过。 |
| 通过 | npm 11.19.1 用 `--package-lock-only --ignore-scripts --strict-peer-deps` 生成 v3 锁；静态验证 221 项解析、直接 pin 一致、官方 URL/完整性字段。未执行 `npm ci`。 |
| 通过 | pip `26.2.2` 的 `lock --only-binary=:all:` 生成 PEP 751 v1.0 锁，35 包符合直接声明，检查官方 wheel URL 与 SHA-256 字段。初次失败于 TLS EOF，受支持模式重试通过。解析环境为 Win x64 CPython 3.12.14，未在目标 3.12.16 用 uv 同步。锁检查不验证下载包内容，也不等于漏洞审计。 |
| 未执行 | TypeScript、ESLint、Prettier、Vite build/dev、Ruff、mypy、pytest、后端启动和 HTTP `/health`、`/docs`、浏览器跨源、目标 SQLite、Tauri 构建、CI。项目未生成 `node_modules` 或 `.venv`。 |

## 未关闭的风险与下一闸门

- 证书/网络模式对 npm、pip 和 uv 可能不同；不得关闭证书验证。目标解释器补丁版本、所选 wheel、依赖完整性和干净安装需实测。Vite 保留 6 主版本，安装后还要审核锁中的安全公告；若需换主版本须有理由和决策记录。
- Starter 未接入统一日志/错误结构、`correlation_id`、Web 健康联通或数据库。Phase 0 需实施并测试最小错误与关联日志；前后端分别可启动只代表基础条件，不代表 Tauri 或浏览器实际联通。CI 如无托管平台，先做等效本地检查并如实记录远端未运行。
- **待批准：** [安装方案 A1–A4](../development/SETUP_WINDOWS.md)（Node/npm、uv、目标 Python、项目锁定依赖）。Rust/MSVC/SDK/WebView2 如需增装另行确认，以 Phase 1 前准备为目标。
- **Phase 1 开始条件：** 完成获批安装及实测，保留类型/质量/测试/构建/服务/HTTP/Git 的真实证据和已知限制；明确 Tauri 编译前置项，必要时先安装并复验；更新本报告并取得作者对 Phase 0 通过的明确确认。
