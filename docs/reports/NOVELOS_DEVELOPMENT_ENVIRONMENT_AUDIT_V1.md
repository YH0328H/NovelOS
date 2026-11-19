# NovelOS 开发环境审计 V1

**2026-11-19，Windows x64，启动准备阶段。** 仅盘点、探测和依赖解析；未安装或修改系统软件、PATH、注册表、证书或系统配置。状态：**PASS** 已存在并实测所列能力；**MISSING** 在项目、当前 PATH 和所查标准位置未发现可用项，不是全盘证明；**VERSION** 版本/目标不符；**UNVERIFIED** 尚未运行、只有安装线索或故意延后。工具 PASS 不自动等于项目或应用 PASS。

## 电脑、文件与连通性

| 项 | 状态 | 证据 |
|---|---|---|
| 系统/架构 | PASS | Enterprise 25H2，Windows build `26200.9711`，x64；按构建号记录，不依赖注册表遗留营销名称。 |
| PowerShell / Git | PASS | PowerShell `7.6.9`；Git `2.56.1.windows.1`，已实际初始化和提交。仓库所有者在不同运行身份下不一致，Git 命令仅使用精确路径的单次 `safe.directory`，未改全局。 |
| CPU / 内存 | PASS | Intel Core i7-13620H，CIM 10 个物理核心，Node 报 16 逻辑核，系统可见内存约 15.8 GiB。 |
| 磁盘 / 项目权限 | PASS | 审计时 C: 可用约 25.7 GiB，D: 约 196.5 GiB；项目可读写，创建报告和 Git 基线已实测。独立受限执行通道在 `.git` 创建后刷新失败，后续仅对任务内命令逐次请求权限；不把它当成源代码缺陷。 |
| PATH | PASS | 23 项；Git 可找到，Node 解析到现有 Codex 运行时，Windows Apps 存在；未从 PATH 找到 npm、Python、uv、Cargo、MSVC。记录匹配情况而不公开完整用户路径。 |
| 代理与配置 | PASS（探测） | 进程中未见 HTTP/HTTPS/ALL/NO_PROXY、npm registry/uv/PyPI 自定义索引、虚拟环境、Cargo/rustup 路径或被检索的模型凭据变量。WinINET 未开启手工代理或自动配置 URL；不代表网络中没有透明代理。未展示变量值、证书内容或密钥。 |
| HTTPS | PASS（公开元数据） | 普通受限探测未获取响应；在获准只读查询中，PowerShell 对 npm、PyPI、GitHub、Astral、Node、Python 官方站点报告 HTTP 200，curl 验证 npm/PyPI 索引可达。npm 使用 Node 系统 CA 后完成锁解析；pip 默认模式曾报 TLS EOF，改用其受支持的传统证书模式后完成锁解析。没有关闭 TLS 校验。公开元数据可达不代表安装文件、模型端点或企业网络都可用。 |

## 前端与质量工具

| 项 | 状态 / 位置 | 证据或阶段 |
|---|---|---|
| Node.js | PASS / 已有非项目运行时 | Codex 随附 Node `24.22.3` x64，`node -p`、`node --test` 可用。项目独立安装仍须批准。 |
| npm | PASS / 已有备用运行时，未在 PATH | 另一应用附带 npm CLI `11.19.1`，通过已有 Node 调用；实际锁解析和 `npm test` 通过。下一阶段以标准终端重验，不依赖另一个应用目录。 |
| pnpm / Corepack | UNVERIFIED / 非基线 | pnpm 有包装器，上轮受限执行报 EPERM；不采用。未找到 Corepack，无需安装。 |
| React、React DOM、TypeScript、Vite、React 插件 | MISSING / 项目未安装 | 在包清单与锁文件中；无 `node_modules`。无 TypeScript 编译、Vite 构建或 React 浏览器渲染证据。 |
| Tailwind CSS、shadcn/ui、Tiptap、Zustand、TanStack Query | MISSING / 延后按需求接入 | 尚未加入安装批次。shadcn/ui 的拟采用组件源码须单独审查，非全局运行时。 |
| Three.js、React Three Fiber、WebGL | MISSING（包）、UNVERIFIED（WebGL） | 未安装；未在目标 WebView2 实测 WebGL/GPU、回落或帧预算。仅候选。 |
| Tauri CLI / JS API、Rust/Cargo、MSVC、Windows SDK | MISSING / Phase 1 | 未从 PATH 或所查常规安装位置发现项目包、工具链、`vswhere` 或 `Windows Kits/10/Include`；不能认定 Tauri 已可编译。 |
| WebView2 Runtime | UNVERIFIED | 标准路径找到可执行文件版本 `157.0.4341.60`；未启动验证。 |
| ESLint、Prettier | MISSING / 项目未安装 | 固定配置和命令已写入，尚未实际运行。 |
| Node 测试、Git hooks、CI | PASS（入口测试）；UNVERIFIED（hooks/CI） | `npm test` 实测 1 通过，仅查 HTML 到入口关联。未发现项目启用 hooks 或远端；没有远端 CI 或工作流实跑。GitHub CLI 未在 PATH，非本地验证必需。 |

## 后端、数据与外部服务

| 项 | 状态 / 位置 | 证据或限制 |
|---|---|---|
| Python / pip | PASS（随附诊断与锁解析）；VERSION（项目固定目标） | 内置 CPython `3.12.14`、pip `26.2.2`，不是固定目标 `3.12.16`，普通 PATH 无 `py`/`python`/`pip`。8 个 `.py` 可编译为内存代码对象，已解析 Windows x64 锁；没有导入应用或使用目标解释器验证安装。 |
| uv | MISSING | 不在 PATH，也未找到可用于项目的本地可执行文件；官方候选 `0.13.9`。 |
| Pydantic v2 / pydantic-settings | PASS（内置 Pydantic 元数据查询）；MISSING（项目） | 内置 Pydantic `2.14.3` 可查；项目未安装 Pydantic 或 settings 套件。 |
| FastAPI、Uvicorn、HTTPX、pytest、Ruff、mypy | MISSING / 项目 | 已声明；没有项目虚拟环境，没有运行 API、后端测试、lint、格式或类型检查。 |
| SQLAlchemy 2 / Alembic | MISSING / Phase 1 | 未声明或安装，本阶段不擅自提前接入数据库层。 |
| SQLite / FTS5 / WAL | PASS（随附 Python 样本）；UNVERIFIED（项目） | SQLite `3.53.1`。内存 FTS5 创建虚表并 MATCH 得到 1；临时本地文件切 WAL 后第二连接读到 1。不是目标 Python、Tauri、中文检索质量或并发压力测试。独立 sqlite3 CLI 非必需。 |
| 模型 API、MCP、外部工具 | UNVERIFIED / 后续 | 无项目 Provider、MCP 注册或端到端鉴权测试。本轮未访问模型账户、未探测 Token。密钥以后由后端本地 `.env` 或凭据存储载入，禁止放 `VITE_*`；按授权选 Provider、接入端点和出站规则。MCP/外部工具必须登记来源、能力、作用域与权限，默认不授予执行权；运行环境按已批准工具逐项验证。 |

安装优先级、版本、官方来源和验证命令见[安装与启动指南](../development/SETUP_WINDOWS.md)。冲突及不同阶段的可运行性见[兼容矩阵](NOVELOS_DEPENDENCY_COMPATIBILITY_MATRIX_V1.md)。
