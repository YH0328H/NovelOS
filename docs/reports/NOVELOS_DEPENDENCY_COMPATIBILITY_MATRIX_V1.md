# NovelOS 依赖兼容矩阵 V1

**取证：2026-11-19；Windows x64。** 声明兼容不是实跑。PASS 仅适用于证据栏列出的实际命令；MISSING 为未装或未发现；VERSION 为已发现但不符固定目标；UNVERIFIED 为未执行组合验证。npm/PyPI 数据取自各方官方包元数据；候选版本不代表全部采用或已安装。

| 组合 | 核对结论 | 实际状态和下一项验证 |
|---|---|---|
| Node `24.22.3` + npm `11.19.1` | [Node 发行索引](https://nodejs.org/dist/index.json)列此 LTS 和随附 npm。已对独立下载 ZIP 校验 SHA-256。 | PASS：项目独立 Node 与随附 npm 实际版本；UNVERIFIED：`npm ci` 和应用检查。 |
| Vite `6.4.6` + React 插件 `4.7.0` | [Vite 元数据](https://registry.npmjs.org/vite/6.4.6)的 Node 范围包含 24；[插件 4.7.0](https://registry.npmjs.org/@vitejs%2Fplugin-react/4.7.0)支持 Vite 6。原浮动 `latest` 查询到 6.3.0 且要求 Vite `^8.0.0`，不是可继续保留的组合。保留 Vite 6 主版本，不隐式升级。 | PASS：严格 peer 锁解析；UNVERIFIED：`npm ci`、平台二进制、类型/构建及安全审阅。 |
| React/React DOM `19.3.1` + React 类型 `19.3.0` + TS `5.7.3` | React DOM 的 peer 覆盖同版本 React，React DOM 类型声明支持该 React 类型。TS 保留 Starter 5.7 线。 | PASS：锁解析；UNVERIFIED：实际 `tsc`、渲染。 |
| ESLint `9.39.4`、typescript-eslint `8.57.0`、Prettier `3.10.1` | 官方 `engines`/peer 范围覆盖 Node 24、ESLint 9、TS 5.7。 | PASS：锁解析；UNVERIFIED：本地 lint/format、Starter 格式差异待实际评估。 |
| Tailwind 4.3.5 / shadcn/ui | Tailwind 候选，插件/Vite peer 和所选 shadcn 组件需逐项验证；CLI/模板不作为全局运行依赖。 | MISSING；Phase 1 原型检查构建、键盘和主题。 |
| Tiptap React `3.34.0` / Zustand `5.1.0` / TanStack Query `5.108.0` | 公开元数据支持 React 19；Tiptap core/pm 同版本配套，Zustand 与 Query 不重复保存远端事实。 | MISSING；随编辑、状态和实际 API 验证后再锁定。 |
| Tauri `2.x` / CLI `2.12.6` / JS API `2.12.5` | npm 元数据存在；[Tauri 先决条件](https://v2.tauri.app/start/prerequisites/)要求 Windows C++ 构建工具、WebView2、Rust MSVC。CLI、JS API、Rust crate 与各插件以 Phase 1 的模板/依赖解析统一选定，不能仅用 npm 版本证明。 | MISSING：Rust/Cargo、MSVC/SDK、Tauri；UNVERIFIED：WebView2 运行、Cargo/Windows SDK 编译和打包。 |
| Rust `1.100.0` x64 MSVC + VS 2022 v143 + SDK `10.0.26100` 系列 | [Rust 稳定渠道](https://static.rust-lang.org/dist/channel-rust-stable.toml)核对候选；不要误选 GNU target。SDK 有无头文件/库以原生 hello build 为准。 | MISSING；Phase 1 在开发者终端核对 `cl`、`rustc -vV`、`cargo check`、Tauri 打包先决项。 |
| Three `0.187.0` / R3F `9.8.2` / React 19.3 | [R3F 元数据](https://registry.npmjs.org/@react-three%2Ffiber/9.8.2)：React、React DOM `>=19 <19.4`，Three `>=0.156`。不代表 GPU 或桌面 WebView2 性能合格。 | MISSING（依赖）；UNVERIFIED（WebGL 2、驱动、DPI、可达性、帧时）；按 ADR-003 比较 2D/3D 原型，保留降级。 |
| CPython `3.12.16` / uv `0.13.9` / FastAPI + Pydantic v2 | [Python standalone x64 发行](https://github.com/astral-sh/python-build-standalone/releases/tag/20261110)包含对应 Windows MSVC 目标；[uv 官方发行](https://github.com/astral-sh/uv/releases/tag/0.13.9)。随附 CPython `3.12.14` 用 pip `26.2.2` 生成了 Windows x64 PEP 751 锁，解析 35 包（FastAPI `0.165.0`、Pydantic `2.14.3`、pytest `8.4.2` 等），记录来源和 SHA-256；同一 cp312 ABI 不等于目标补丁版本的安装保证。 | PASS：随附环境锁解析与静态一致性；VERSION：随附解释器不是固定目标；MISSING：目标环境/uv；UNVERIFIED：目标 uv 同步、后端测试、mypy、Ruff、启动。 |
| SQLAlchemy `2.x` / Alembic `1.x` / SQLite | [PyPI](https://pypi.org/) 官方元数据指向 SQLAlchemy `2.1.9` 和 Alembic `1.20.1` 支持 Python 3.12；只是候选，Phase 1 决定配对与锁定。 | MISSING；迁移升级/回滚、重开、事务与错误测试在 Phase 1。 |
| SQLite / FTS5 / WAL | [SQLite FTS5](https://sqlite.org/fts5.html) 和 [WAL 手册](https://sqlite.org/wal.html)：检查实际编译、同机本地存储约束及 WAL 修复；若开启 WAL，按手册核对实际 SQLite 至少是 `3.51.3` 或含修复的维护 backport。 | PASS：随附 Python `3.53.1` 的 FTS5 和 WAL 样本；UNVERIFIED：目标 Python/Tauri、迁移、并发与中文检索。 |

对外 API、MCP、3D、数据库不因元数据相容而提前接入。正式装机需记录命令、版本、解析和实际退出码；锁定失败不能静默换主版本或关闭校验。

## A1–A4 执行复核

- `package-lock.json` v3 静态核对 **221** 个解析项、官方来源及完整性字段，直接依赖与 `package.json` 一致。确认实际脚本：`dev`、`build`、`preview`、`type-check`、`lint`、`format`、`format:check`、`test`。本轮未执行会写源码的 `format`。
- `pylock.toml` PEP 751 v1.0 静态核对 **35** 个包、名称/版本、SHA-256、Windows x64 CPython 3.12 兼容 wheel 标签及直接依赖版本范围；开发组确含 Ruff、mypy、pytest。此标签核对使用已有 3.12.14，不是目标解释器安装。uv [官方文档](https://docs.astral.sh/uv/pip/compile/)明确支持 `uv pip sync pylock.toml`；没有执行该命令，仍未验证这份锁的实际同步。
- 官方 Release 确认 uv `0.13.9` Windows x64 归档及目标 CPython `3.12.16` x64 Windows MSVC 归档和期望哈希。A2 已通过作者提供的官方 x64 ZIP 校验、解压和版本实测。A3、A4 未执行；锁文件和已批准工具版本均未变更。
