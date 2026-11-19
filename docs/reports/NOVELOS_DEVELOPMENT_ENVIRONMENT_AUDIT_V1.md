# NovelOS 开发环境审计 V1

**2026-11-19，Windows x64，A1–A4 PASS；0-F 本地应用实测 PASS；Phase 0 已由作者正式签收。** Phase 0 未修改系统 PATH、注册表、证书或系统配置。当前状态：**PASS** 实测通过；**FIXED** 修复并复验通过；**FAIL** 实测未通过；**BLOCKED** 外部条件阻塞；**NOT RUN** 未执行。历史盘点中的 **MISSING**、**VERSION**、**UNVERIFIED** 保留原义。

## A4 锁定依赖安装记录（2026-11-19）

### 恢复执行：锁定安装和依赖检查通过

- 复用 Node `24.22.3` x64、npm `11.19.1`、uv `0.13.9` x64 与后端现有 CPython `3.12.16` x64 虚拟环境。npm v3 锁的 221 个依赖条目及后端 PEP 751 v1.0 锁的 35 个 wheel 包均通过静态核对（两项退出 `0`）；前端没有 `node_modules`，后端无第三方分发。只读执行 `npm config get userconfig globalconfig registry strict-ssl`（使用下文相同配置覆盖参数），退出 `0`，确认两条路径不同且均不存在、源为官方 HTTPS registry、`strict-ssl=true`。未创建配置文件。
- **前端命令：** 在 `apps/desktop`，`$r` 为仓库绝对路径，`$d="$r\.cache\tools\node-v24.22.3-win-x64"`，`$n="$d\node.exe"`，`$m="$d\node_modules\npm\bin\npm-cli.js"`。仅在安装进程前置 `$d` 到 PATH；执行 `& $n --use-system-ca $m ci @flags` 和 `& $n --use-system-ca $m ls --depth=0 @flags`。两次 `@flags` 均为 `"--userconfig=$r\.cache\tools\a4-npm-user.npmrc" "--globalconfig=$r\.cache\tools\a4-npm-global.npmrc" "--cache=$r\.cache\tools\npm-cache" --registry=https://registry.npmjs.org/ --strict-ssl=true --global=false --include=dev --include=optional --no-audit --no-fund --no-update-notifier`。
- **前端实测：** `npm ci` 退出 `0`，`added 171 packages in 28s`，安装于 `apps/desktop/node_modules`。`npm ls --depth=0` 退出 `0`，输出 10 项且全部与清单一致：`@types/react-dom@19.3.0`、`@types/react@19.3.0`、`@vitejs/plugin-react@4.7.0`、`eslint@9.39.4`、`prettier@3.10.1`、`react-dom@19.3.1`、`react@19.3.1`、`typescript-eslint@8.57.0`、`typescript@5.7.3`、`vite@6.4.6`。npm 提示 ESLint `9.39.4` 已停止支持，以及 `esbuild@0.25.12` 的 `postinstall` 未被 `allowScripts` 覆盖；未调整版本或批准脚本，不据此推断 Vite 构建能力。
- **后端命令：** 在 `apps/backend`，`$u="$r\.cache\tools\uv-0.13.9\uv.exe"`，`$p="$r\apps\backend\.venv\Scripts\python.exe"`，`@flags` 为 `--no-config --no-python-downloads --system-certs --cache-dir "$r\.cache\tools\uv-cache"`。执行 `& $u @flags pip sync --python $p --require-hashes pylock.toml` 与 `& $u @flags pip check --python $p`。从现有锁的官方 PyPI wheel URL 同步，启用哈希检查，不使用系统 Python 或未锁定安装。
- **后端实测：** 同步退出 `0`，`Prepared 35 packages in 6.02s`、`Installed 35 packages in 2.50s`，仅写入现有后端 `.venv` 和项目缓存。依赖检查退出 `0`，`Checked 35 packages in 6ms`、`All installed packages are compatible`。uv 提示 pylock 支持仍为实验功能；未压制警告。
- 两份清单及两份锁文件的安装前后 SHA-256 相同。未修改系统配置或应用源码；未运行应用测试、格式/类型检查、构建、服务或 HTTP 验证。依赖检查不等于运行验证或漏洞审计。

### 首次尝试：配置加载失败（历史记录）

- 安装前以完整路径执行 Node 版本/架构查询、`npm-cli.js --version`、`uv.exe --version` 和虚拟环境 Python 标准库探针，四项退出码均为 `0`。结果分别为 Node `v24.22.3 x64`、npm `11.19.1`、uv `0.13.9 x86_64-pc-windows-msvc`、CPython `3.12.16 AMD64`。后端 `.venv` 指向已有项目内 CPython，第三方分发清单为空；前端无 `node_modules`。
- 两端锁文件解析与直接依赖比对均退出 `0`：npm v3 锁含 221 个依赖条目（另有项目根条目），10 个直接依赖版本一致，检查了官方 registry URL 与 SHA-512 字段；Python PEP 751 v1.0 锁含 35 个仅 wheel 包，8 项直接声明的版本范围匹配，检查了官方 wheel URL 与 SHA-256 字段。静态核对不代表已下载或校验实际包内容。
- 实际命令：在 `apps/desktop` 以完整路径调用项目 Node 和随附 npm CLI：`& $n --use-system-ca $m ci --userconfig=NUL --globalconfig=NUL "--cache=$r\.cache\tools\npm-cache" --registry=https://registry.npmjs.org/ --strict-ssl=true --global=false --include=dev --include=optional --no-audit --no-fund --no-update-notifier`。`$r` 为仓库绝对路径，`$n` 为 `$r\.cache\tools\node-v24.22.3-win-x64\node.exe`，`$m` 为同一 Node 目录下的 `node_modules\npm\bin\npm-cli.js`。仅为该 PowerShell 进程设置 Node 路径前缀；未修改用户或系统 PATH，未关闭 TLS 校验。
- `npm ci` 退出 `1`：`Exit prior to config file resolving`；npm 将用户配置和全局配置均解析为 `apps\desktop\NUL`，并拒绝重复加载（`double-loading config ... as "global", previously loaded as "user"`）。来源配置指向官方 HTTPS registry，但未进入依赖下载或安装，没有包完整性实测结果。按失败即停要求，未重试，未执行 `npm ls --depth=0`、`uv pip sync --python <项目虚拟环境解释器> pylock.toml` 或 `uv pip check --python <项目虚拟环境解释器>`，三项无退出码。
- 失败后复查：前端 `node_modules` 和预定 npm 缓存目录均未生成；后端虚拟环境第三方分发清单仍为空（复查退出 `0`）；两个依赖清单、两个锁文件的 SHA-256 与安装前相同。建议获准恢复后，先用只读命令验证两个不同的项目内空 npm 配置路径，再重试锁定安装；不需要修改清单或锁文件。应用检查、构建、启动和 HTTP 联通未执行，留待 0-F。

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
| Node.js | PASS / 项目独立运行时 | 已从通过 SHA-256 核对的官方 ZIP 解压到 `.cache/tools/node-v24.22.3-win-x64/`；按完整路径运行 `node.exe` 确认 `v24.22.3 x64`（退出码 0）。 |
| npm | PASS / Node 随附 | 使用项目独立 Node 调用同一 ZIP 内的 `node_modules/npm/bin/npm-cli.js --version`，确认 `11.19.1`（退出码 0）；A4 已在 `apps/desktop/node_modules` 完成锁定安装。 |
| pnpm / Corepack | UNVERIFIED / 非基线 | pnpm 有包装器，上轮受限执行报 EPERM；不采用。未找到 Corepack，无需安装。 |
| React、React DOM、TypeScript、Vite、React 插件 | PASS（安装、构建与浏览器） | 已实测 TS、Vite 生产构建、开发服务及 Chrome 实际渲染。 |
| Tailwind CSS、shadcn/ui、Tiptap、Zustand、TanStack Query | MISSING / 延后按需求接入 | 尚未加入安装批次。shadcn/ui 的拟采用组件源码须单独审查，非全局运行时。 |
| Three.js、React Three Fiber、WebGL | MISSING（包）、UNVERIFIED（WebGL） | 未安装；未在目标 WebView2 实测 WebGL/GPU、回落或帧预算。仅候选。 |
| Tauri CLI / JS API、Rust/Cargo、MSVC、Windows SDK | MISSING / Phase 1 | 未从 PATH 或所查常规安装位置发现项目包、工具链、`vswhere` 或 `Windows Kits/10/Include`；不能认定 Tauri 已可编译。 |
| WebView2 Runtime | UNVERIFIED | 标准路径找到可执行文件版本 `157.0.4341.60`；未启动验证。 |
| ESLint、Prettier | PASS（安装及 lint）；FIXED（源码格式） | ESLint `9.39.4` 检查通过；两处遗留格式修复后 Prettier 复验通过。停止支持仍是维护风险。 |
| Node 测试、Git hooks、CI | PASS（入口测试）；UNVERIFIED（hooks/CI） | `npm test` 实测 1 通过，仅查 HTML 到入口关联。未发现项目启用 hooks 或远端；没有远端 CI 或工作流实跑。GitHub CLI 未在 PATH，非本地验证必需。 |

## 后端、数据与外部服务

| 项 | 状态 / 位置 | 证据或限制 |
|---|---|---|
| Python / pip | PASS（目标解释器与依赖安装） | 项目内 uv 管理的 CPython `3.12.16` AMD64；`apps/backend/.venv/Scripts/python.exe` 版本和 64 位实测通过，使用 uv 同步项目依赖，未向虚拟环境安装 pip。既有随附 CPython `3.12.14` 与 pip `26.2.2` 保留；先前 PATH 探测只发现 WindowsApps 名称入口，未调用。 |
| uv | PASS / 项目独立工具 | 作者提供的本地 x64 ZIP 大小和 SHA-256 与官方 `0.13.9` 发行一致。完整路径执行 `uv.exe --version` 确认 `0.13.9`，并已用于 A3。A4 锁定同步和依赖检查均通过。 |
| Pydantic v2 / pydantic-settings | PASS（安装）；UNVERIFIED（应用运行） | 早期内置 Pydantic `2.14.3` 元数据可查；A4 在项目中安装 Pydantic `2.14.3` 和 pydantic-settings `2.16.3`。 |
| FastAPI、Uvicorn、HTTPX、pytest、Ruff、mypy | PASS（安装、检查与运行） | 35 包兼容，9 项测试通过；Ruff、mypy 及源目录导入通过，真实 Uvicorn 提供健康和文档路径。 |
| SQLAlchemy 2 / Alembic | MISSING / Phase 1 | 未声明或安装，本阶段不擅自提前接入数据库层。 |
| SQLite / FTS5 / WAL | PASS（项目目标 Python） | 项目 `.venv` 实测 SQLite `3.53.1`。内存 FTS5 创建、写入、MATCH、删除记录并删除虚表通过；临时本地库启用 WAL 并确认 WAL 文件，第二连接读取已提交的插入和更新通过。探针退出码 `0`；不是 Tauri、中文检索质量或并发压力测试。 |
| 模型 API、MCP、外部工具 | UNVERIFIED / 后续 | 无项目 Provider、MCP 注册或端到端鉴权测试。本轮未访问模型账户、未探测 Token。密钥以后由后端本地 `.env` 或凭据存储载入，禁止放 `VITE_*`；按授权选 Provider、接入端点和出站规则。MCP/外部工具必须登记来源、能力、作用域与权限，默认不授予执行权；运行环境按已批准工具逐项验证。 |

安装优先级、版本、官方来源和验证命令见[安装与启动指南](../development/SETUP_WINDOWS.md)。冲突及不同阶段的可运行性见[兼容矩阵](NOVELOS_DEPENDENCY_COMPATIBILITY_MATRIX_V1.md)。

## 0-F 执行记录（2026-11-19）

以下为首次检查在格式门槛停止时的历史记录；后续修复与实测结果见下方「连续推进」。

环境：Windows NT `10.0.26200.0` x64，PowerShell；`$node` 为 `.cache/tools/node-v24.22.3-win-x64/node.exe` 的绝对路径，`$npm` 为同目录内 `node_modules/npm/bin/npm-cli.js`，`$uv` 为 `.cache/tools/uv-0.13.9/uv.exe`，`$p` 为 `apps/backend/.venv/Scripts/python.exe`。仅在进程环境优先使用项目 Node，npm 设为离线。Git 因执行账户与仓库所有者不同，以进程级 `safe.directory` 指定仓库，不改全局配置。

| 目录 / 执行命令 | 关键结果 | 退出码 |
|---|---|---|
| 根目录：`& $node -p 'JSON.stringify([process.version,process.arch])'` | `v24.22.3`、`x64` | `0` |
| 根目录：`& $node $npm --version` | `11.19.1` | `0` |
| 根目录：`& $uv --version` | `0.13.9`，`x86_64-pc-windows-msvc` | `0` |
| 根目录：`& $p --version` | `Python 3.12.16`；FTS5/WAL 沿用 A3 实测，未重复运行。 | `0` |
| `apps/desktop`：`& $node $npm ls --depth=0` | 10 项直接依赖，与 A4 一致。 | `0` |
| `apps/backend`：`& $uv pip check --python $p` | 检查 35 包，`All installed packages are compatible`。 | `0` |
| `apps/desktop`：`& $node $npm run lint` | `eslint src vite.config.ts` 无错误。 | `0` |
| `apps/desktop`：`& $node $npm run format:check` | `prettier --check src test vite.config.ts index.html` 报 `src/App.tsx`、`src/styles.css` 格式问题，随即停止。 | `1` |
| 根目录：`git diff HEAD --exit-code -- apps/desktop/src/App.tsx apps/desktop/src/styles.css` | 无输出，两文件与 `HEAD` 一致。 | `0` |

未执行：前端类型检查、测试、构建，后端语法编译、Ruff、mypy、pytest，两端启动、独立 HTTP 和浏览器跨源；均无退出码。未执行格式修复、依赖同步或安装脚本，未创建 `.env`。

警告复判：ESLint 停止支持未阻塞本轮 lint；esbuild 的 `postinstall` 未被 `allowScripts` 覆盖是否影响 Vite，仍待实际构建和启动；uv 的 PEP 751 实验提示来自锁定安装，本轮不重新解析或同步，现有环境通过 `uv pip check`，但后端应用未运行。没有证据表明三项警告造成此次格式失败。

### 0-F 连续推进：格式、静态检查与构建

复用上节工具和环境。`prettier --find-config-path src/App.tsx` 找到 `.prettierrc.json`（单引号、末尾逗号、100 列）；`prettier --write src/App.tsx src/styles.css` 退出 `0`，只改两处 Starter 格式。前端 `npm run lint`、`npm run format:check`、`npm run type-check`、`npm run test`、`npm run build` 均退出 `0`：格式已复验，入口测试 1/1，Vite 6.4.6 转换 29 个模块并生成 `dist`。后端 `uv pip check --python $p`、`python -m compileall -q novelos_api tests`、`python -m ruff check .`、`python -m ruff format --check .`、`python -m mypy novelos_api tests`、`python -m pytest` 均退出 `0`：35 包兼容、8 文件格式/类型通过、1 个健康测试通过。测试报告原有 Starlette TestClient 的 httpx 弃用提示。源目录实际导入 `novelos_api.main:app` 并生成 OpenAPI 成功（退出 `0`，包含 `/` 和 `/health`）。

### 0-F 连续推进：最终运行复验

| 命令 / 检查 | 最终证据 |
|---|---|
| 前端 `npm run lint`、`npm run format:check`、`npm run type-check`、`npm run test`、`npm run build` | 各退出 `0`；1/1 测试、Vite 6.4.6 构建 29 模块。 |
| 后端 `uv pip check --python $p`、`python -m compileall -q novelos_api tests`、`python -m ruff check .`、`python -m ruff format --check .`、`python -m mypy novelos_api tests`、`python -m pytest` | 各退出 `0`；35 包，10 文件，9 项测试通过，1 条原有弃用提示。中途 Ruff 和 mypy 各退出 `1`：宽泛异常捕获、响应头类型过窄；改用框架中间件和 `Mapping` 后通过，未关闭规则。 |
| 项目 Python 导入 `novelos_api.main:app` 并调用 `app.openapi()` | 退出 `0`，`NovelOS API 0.1.0 ['/', '/health']`。 |
| `& $node .cache/novelos-0f-smoke.cjs --baseline`（修复前；`NOVELOS_SMOKE_API_PORT=18000`） | 探针退出 `0` 表示成功复现：HTTP `200` 但 Chrome 报 `MissingAllowOriginHeader`；另有缺失 favicon `404`。最初默认端口探针退出 `1`；`netstat -ano -p tcp` 确认 `8000` 已被 PID 4 监听，未动原服务。 |
| `& $node .cache/novelos-0f-smoke.cjs`（修复后，相同端口） | 首次退出 `1`：自编 PowerShell 探针变量 `$home` 与内置变量冲突，不是应用故障；更名后完整复验退出 `0`。 |
| `python -m uvicorn novelos_api.main:app --host 127.0.0.1 --port 18000`；`npm run dev -- --host 127.0.0.1` | 探针捕获 `Application startup complete` 与 Vite `ready`，前端严格端口 `1420`，进程内 `VITE_NOVELOS_API_PORT=18000`；服务结束由探针主动清理。 |
| `Invoke-RestMethod` 访问 `/health`；`Invoke-WebRequest -UseBasicParsing` 访问 Starter 首页和 `/docs` | PowerShell 退出 `0`；三者 HTTP `200`，健康 JSON 为 `{"status":"ok","service":"novelos-api"}`，`/docs` 返回 Swagger UI HTML；未将此结果算作外部 Swagger CDN 验证。 |
| 已安装的 Chrome Headless `158.0.8127.37` | `127.0.0.1:1420` 实际 React 标题、样式、CSSOM 与 HEAD 等价；应用主动取得健康 `200` 并显示「API 已联通」，无控制台警告/错误。`localhost:1420` 负例实际被 CORS 拒绝，显示「API 未联通」，无绿点。 |
| HTTP GET、OPTIONS、404 与日志 | 允许来源 GET 预检 `200`；非允许来源和 POST 预检 `400`。非允许来源 GET 无允许来源头。真实 404 响应头、响应体与日志均为 `phase0f-smoke`；422/500 使用 pytest 夹具，不开放生产故障路由。 |
| `taskkill.exe /PID <本轮 PID> /T /F`，随后检查 PID 与端口 | 三次退出 `0`；Chrome、Vite、Uvicorn 的测试进程树均清理，`1420` 和 `18000` 无监听；未动 `8000`。 |

**复现：** 本机验收脚本位于忽略目录 `.cache/novelos-0f-smoke.cjs`。在项目根仅为当前 PowerShell 进程优先使用项目 Node，设置 `$env:NOVELOS_SMOKE_API_PORT='18000'` 后运行最终探针；测试端口需空闲。不用历史 `--baseline` 参数验证修复后版本。也可按上表分别启动服务，在 Chrome 对两个 Origin 查看页面状态、网络与控制台；结束自己启动的服务即可。

**工具链风险：** ESLint 9.39.4 停止支持未影响 lint；未批准 esbuild `postinstall`，当前安装仍通过 Vite 生产构建、开发服务和浏览器渲染；uv PEP 751 提示未影响已装依赖检查、9 项测试或 Uvicorn 启动，本轮未重新解析或同步。Starlette TestClient 的 httpx 弃用仍保留，无依赖调整。

**完整性：** 两份依赖清单与两份锁的 SHA-256 与开始时一致；`develop` `985f6af`、`main` `009f910`，暂存区为空。既有报告保留历史证据，`AGENTS.md`、规范索引、兼容矩阵、`.agents/` 未改动。未新建 `.env`、未重新安装、未提交、不进入 Phase 1。远程 CI、依赖安全公告审查、Tauri/WebView2 为 NOT RUN。
