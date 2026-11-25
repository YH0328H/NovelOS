# NovelOS Phase 0 最终工程准备验收报告

**2026-11-19｜A1–A4 PASS；0-F 本地应用验收 PASS；Phase 0 已由作者正式签收。** 复用项目运行时和原锁依赖，已复验两端质量、构建、HTTP、浏览器及日志。Phase 0 实测未改依赖、锁文件或系统配置。

## 交付与阶段

| 阶段 | 截至本轮状态 |
|---|---|
| 0-A 项目检查 | 完成：六份正式规范、README、前次报告、现有代码和 Git 初始状态均核对。[工程检查修订](NOVELOS_PHASE_0_ENGINEERING_INSPECTION_REPORT.md)。 |
| 0-B 环境盘点 | 完成盘点和安装方案，不等于工具齐备。[环境审计](NOVELOS_DEVELOPMENT_ENVIRONMENT_AUDIT_V1.md)和[兼容矩阵](NOVELOS_DEPENDENCY_COMPATIBILITY_MATRIX_V1.md)。 |
| 0-C 决策和设计 | ADR-001 审批顺序与 State Manager 边界、ADR-002 空间入口均已批准并同步规范。ADR-003 混合及 2D 回落原则批准；Three.js/R3F 仍是候选。四份设计交付：视觉、空间布局、交互、资产；没有 UI/模型/3D 原型安装或实测。[文档索引](../README.md)。 |
| 0-D 工程基线 | 本地 Git `main` 原始 27 文件快照 `009f910b8e6ee62adefe3a6aa18b4be50d100f74`；准备工作在 `develop`，`feature/*` 和 `fix/*` 约定已文档化，无远端或推送。README、AGENTS、忽略规则、占位模板、工程规范和启动指南已准备。A4 验证项目内锁定安装，0-F 验证运行时错误关联；远程 CI 未运行。 |
| 0-E 安装 | A1 PASS：Node `24.22.3` x64、npm `11.19.1`。A2 PASS：uv `0.13.9`。A3 PASS：CPython `3.12.16` x64、项目虚拟环境和 SQLite 探针。A4 PASS：前端安装 171 包、后端安装 35 包；两端依赖检查通过。Rust/Cargo、MSVC、Windows SDK 未安装。 |
| 0-F 工程实跑 | PASS：格式、浏览器联通及图标问题已闭环；两端质量、测试、构建或源目录验证、HTTP、实际渲染、CORS 正反例、日志关联和进程清理实测通过。 |

## 真实验证记录

### 本轮命令、来源与停止点

以下目录相对项目根，工具执行时均使用完整路径。预检以 `Invoke-RestMethod` 读取 Node 官方发行索引、SHA-256 清单与 GitHub 两个正式 Release 的归档元数据；用已有 Python + `tomllib` / `json` 核对双锁、脚本及依赖（退出码 0）。未关闭 TLS 校验。

| 步骤 | 命令、校验及实际结果 |
|---|---|
| A1 | 下载 [Node 官方 ZIP](https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-x64.zip)：`curl.exe --fail --silent --show-error --location --max-time 180 --output $zip <URL>`，退出码 0。`Get-FileHash -Algorithm SHA256` 匹配官方清单：`e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f`。`Expand-Archive` 成功解压到 `.cache/tools/node-v24.22.3-win-x64/`；`node.exe -p 'process.version+" "+process.arch'` 返回 `v24.22.3 x64`，`node.exe <npm-cli.js> --version` 返回 `11.19.1`，均退出码 0。 |
| A2 | [uv 官方正式 ZIP](https://github.com/astral-sh/uv/releases/download/0.13.9/uv-x86_64-pc-windows-msvc.zip)，期望 SHA-256 `edd61f7f5728a56cc62455386661860bdfc7bab65872f39b0c25bdcc1d8e1beb`。`curl.exe --fail --silent --show-error --location --max-time 120 --output $zip <URL>` 退出码 **28**，耗时约 120 秒，只收到 `5,825,664 / 15,567,875` 字节。保留 `.cache/tools/uv-0.13.9-x64.zip`；未验哈希、未解压到 `.cache/tools/uv-0.13.9/`、未执行版本命令。 |
| A3 | 已用 uv `0.13.9` 项目隔离安装 CPython `3.12.16`，并创建 `apps/backend/.venv`。完整证据见下方 A3 实测。 |
| A4（A3 验收时） | 当时未运行 `npm ci`、`uv pip sync` 或 `pip install`；虚拟环境仅用于标准库验证。后续尝试见下方 A4 记录。 |

### A2 恢复记录（2026-11-19）

- 原部分文件 `.cache/tools/uv-0.13.9-x64.zip`：`5,825,664` 字节，官方完整文件预期 `15,567,875` 字节。现场 SHA-256：`cf04c991bef2129e432de2361e15d69541364cb6acad438c089de5bd49a47e6a`，不用于完整性判定。原文件未覆盖。
- GitHub Release API 限流；改读同一官方 Release 的 ZIP `.sha256` 附件，`curl.exe` 退出码 0，公布哈希与前次记录一致：`edd61f7f5728a56cc62455386661860bdfc7bab65872f39b0c25bdcc1d8e1beb`。
- 通过官方 HTTPS 地址重新下载到独立目标 `.cache/tools/uv-0.13.9-x64-full.zip`；`curl.exe` 退出码 `28`，约 `21,048 ms` 后报告无法连接 `github.com:443`。未取得完整 ZIP，未执行完整文件 SHA-256 比对、解压或 `uv --version`。按指令停止，A3/A4 未执行。
- 作者首先提供了 ARM64 ZIP；大小及 SHA-256 与批准的 x64 发行不符，当时未解压，随后改用作者提供的 `D:\AIWorks\Downloads\uv-x86_64-pc-windows-msvc.zip`。实测 `15,567,875` 字节，`Get-FileHash -Algorithm SHA256` 匹配官方公布值 `edd61f7f5728a56cc62455386661860bdfc7bab65872f39b0c25bdcc1d8e1beb`。
- ZIP 三个根目录文件 `uv.exe`、`uvw.exe`、`uvx.exe` 均完整解码，长度匹配，PE 头均为 AMD64。校验通过后解压到 `.cache/tools/uv-0.13.9/`；按完整路径执行 `uv.exe --version` 返回 `uv 0.13.9 (6b2d39dcc 2026-11-17 x86_64-pc-windows-msvc)`，退出码 `0`。已安装 `uv.exe` SHA-256：`7e6349bc24cfc7249f892c41298e4371826a19008c3cbcfe13eacd08ac398470`。旧部分文件未覆盖，本轮到 A2 为止。

### A3 实测（2026-11-19）

- 安装前确认 `develop` 仅有既存三份报告修改；`main` 为 `009f910b8e6ee62adefe3a6aa18b4be50d100f74`。项目及所查 uv 目录没有解释器或虚拟环境冲突，无已激活虚拟环境。完整路径执行 `uv.exe --version` 确认为 `0.13.9`、退出码 `0`。
- 官方 Release API 复核 CPython 3.12.16 Windows x64 的 `20261110` 发行归档元数据：`47,438,699` 字节，公布 SHA-256 `e23fe5b16926de1d81661b1a97352e89fb167549c55a6825796ccd0f32ec7f1b`。这个值是对该归档的元数据核对；实际安装由 uv 自身选择和下载发行构件，未另外对其下载文件计算 SHA-256 或断言是同一归档。
- 用进程级 `UV_PYTHON_INSTALL_DIR` 和 `UV_CACHE_DIR` 限定在 `.cache/tools/`；完整路径运行 `uv --no-config --system-certs python install 3.12.16 --no-bin --no-registry`，退出码 `0`。未用 `--default`，未修改系统 PATH、注册表或创建全局别名。
- 初次 `python find` 因 `--managed-python` 与已经设置的 `UV_PYTHON_PREFERENCE=only-managed` 互斥而退出 `2`；移除重复参数后，`uv --no-config --no-python-downloads python find 3.12.16` 退出 `0`，得到 `.cache/tools/python/cpython-3.12.16-windows-x86_64-none/python.exe`。未重新下载或覆盖解释器。
- 在 `apps/backend` 执行 `uv --no-config --no-python-downloads venv --python 3.12.16 .venv`，退出 `0`。`apps/backend/.venv/Scripts/python.exe --version` 返回 `Python 3.12.16`，退出 `0`。标准库确认虚拟环境隔离、基础解释器路径与 `uv python find` 一致，指针宽度 `64` 位、`AMD64`，`sqlite3.sqlite_version` 为 `3.53.1`。
- FTS5 内存虚表创建、插入、MATCH、删除记录后无搜索命中、删除虚表均通过。临时本地库 `PRAGMA journal_mode=WAL` 返回 `wal`，存在 WAL 文件；第二连接先读到已提交插入值 `17`，再读到已提交更新值 `23`。联合探针退出码 `0`。未启动应用或运行项目测试。

### A4 恢复执行与验收（2026-11-19）

| 操作 | 实测结果 | 退出码 |
|---|---|---|
| `npm config get userconfig globalconfig registry strict-ssl` | 两条独立项目路径，官方 npm registry，启用 TLS 校验；未重现配置冲突。 | `0` |
| `npm ci` | 原 v3 锁，项目内安装 171 包。 | `0` |
| `npm ls --depth=0` | 10 项直接依赖全部与项目清单一致。 | `0` |
| `uv pip sync --python $p --require-hashes pylock.toml` | 原 PEP 751 锁，向现有后端虚拟环境安装 35 包，`$p` 为该环境的绝对解释器路径。 | `0` |
| `uv pip check --python $p` | `Checked 35 packages in 6ms`；`All installed packages are compatible`。 | `0` |

完整命令、版本、输出和缓存路径见[环境审计报告](NOVELOS_DEVELOPMENT_ENVIRONMENT_AUDIT_V1.md)。安装前后四份清单/锁文件 SHA-256 一致；只在项目目录安装和缓存，未动源码或系统配置。`develop` 仍为 `985f6af`，`main` 仍为 `009f910`；保留三份既有报告改动，本轮只更新环境审计和最终验收报告，未提交 Git。

ESLint 停止支持、esbuild 安装脚本未被 `allowScripts` 覆盖、uv 的 pylock 实验功能警告均保留。未批准安装脚本、未调整版本；Vite 构建、应用质量和服务能力仍未验证。

### A4 首次安装尝试（2026-11-19，历史记录）

- 前置核对：四项工具版本检查和两项锁文件静态核对均退出 `0`。npm v3 锁与前端 10 项直接依赖一致；PEP 751 v1.0 锁含 35 个 wheel 包，满足后端 8 项直接声明。后端虚拟环境为空，前端无 `node_modules`。
- 前端：项目 Node 调用随附 npm CLI 执行 `npm ci`，退出 `1`。本次调用的 `--userconfig=NUL` 和 `--globalconfig=NUL` 被 npm 解析为同一路径，报 `double-loading config`；未进入下载或安装。`npm ls --depth=0` 未执行，无退出码。
- 后端：按失败即停要求，未执行 `uv pip sync` 或 `uv pip check`，无退出码；未验证 uv 同步现有锁文件的运行结果。失败后两端仍未安装依赖，两份清单和两份锁文件 SHA-256 不变。完整命令和现场记录见 [环境审计报告](NOVELOS_DEVELOPMENT_ENVIRONMENT_AUDIT_V1.md#A4-锁定依赖安装记录2026-11-19)。
- Git 基线：`develop` 为 `985f6af`，`main` 保留原始 Starter `009f910`；保留三份报告的既有未提交修改，本轮只更新环境审计与最终验收报告，不提交。

### 历史基线证据与验收缺口


| 结果 | 证据及限制 |
|---|---|
| 通过 | `node --test apps/desktop/test/starter.test.mjs` 和现有 npm 执行 `npm test` 各 1/1。测试只校核 HTML/React 入口文件，不证明 React 或 Vite 浏览器运行。`node --check` 与前端 JSON 解析成功。 |
| 通过 | Python `compile()` 验证 8 个 `.py` 的语法；未导入使用外部依赖的 API。随附 SQLite `3.53.1` 通过内存 FTS5 查询，临时本地文件 WAL 模式第二连接读取通过。 |
| 通过 | npm 11.19.1 用 `--package-lock-only --ignore-scripts --strict-peer-deps` 生成 v3 锁；静态验证 221 项解析、直接 pin 一致、官方 URL/完整性字段。未执行 `npm ci`。 |
| 通过 | pip `26.2.2` 的 `lock --only-binary=:all:` 生成 PEP 751 v1.0 锁，35 包符合直接声明，检查官方 wheel URL 与 SHA-256 字段。初次失败于 TLS EOF，受支持模式重试通过。解析环境为 Win x64 CPython 3.12.14，未在目标 3.12.16 用 uv 同步。锁检查不验证下载包内容，也不等于漏洞审计。 |
| 未执行 | TypeScript、ESLint、Prettier、Vite build/dev、Ruff、mypy、pytest、后端启动和 HTTP `/health`、`/docs`、浏览器跨源、Tauri 构建、CI。两端锁定安装已在 A4 通过；目标 SQLite 标准库探针通过，不代表应用数据库已验证。 |

## 0-F 首轮停止记录（2026-11-19，历史）

依据：06 §5–6、§13–15，Windows 安装指南、工程规范和本报告。`develop` 为 `985f6af`、`main` 为 `009f910`，暂存区无改动；保留三份报告、`AGENTS.md`、规范索引的既有修改及未跟踪的 `.agents/`。当前会话找到仓库内开发流程文件并按其流程执行。

逐条命令与结果见[环境审计](NOVELOS_DEVELOPMENT_ENVIRONMENT_AUDIT_V1.md#0-f-执行记录2026-11-19)。前端 `npm run lint` 退出 `0`；`npm run format:check` 退出 `1`，报告 `src/App.tsx` 和 `src/styles.css` 格式不符。两文件均与 `HEAD` 一致，确认为 Starter 遗留格式，不是本轮改动。指南要求任何一步非零退出即停止，遗留格式应单独审查；本轮未修复。

| 0-F 后续门槛 | 结果 |
|---|---|
| 前端 `npm run type-check`、`npm test`、`npm run build` | 未执行，无退出码；历史入口烟测不计入本轮。 |
| 后端 `compileall`、Ruff lint/format、mypy、pytest | 未执行，无退出码；指南要求源目录静态验证，不要求额外打包。 |
| Vite dev 和 Uvicorn（仅绑定 `127.0.0.1`） | 未启动。 |
| Starter 页面、API `/docs`、`/health`、实际浏览器跨源行为 | 未验证，无人工验收、HTTP 状态、Origin 或 CORS 证据。Starter 无主动健康请求；独立 HTTP 可访问不等于前后端闭环。 |

本轮只增量更新两份报告，无源码修复、安装、锁变更、Git 提交或新 ADR。建议作者单独审查并授权最小格式整理，复验后继续 0-F。运行时统一日志、错误体与 `correlation_id`（同 ID、代表性 4xx/500）、CI 与依赖安全审查仍为既有缺口。

### 连续推进：运行基线

作者授权补救后，前端格式和构建、后端静态检查与现有测试均已通过。实际 Chrome 验证确认 Starter 页面和 CSS 可渲染，独立 HTTP 访问 `/health` 与 `/docs` 均为 `200`，但浏览器从 `http://127.0.0.1:1420` 获取健康响应时遇到 `MissingAllowOriginHeader`；浏览器另报资源 `404`，定位为 Starter 缺少 favicon。原 `8000` 已被系统监听，本轮将 Uvicorn 测试切换到 `127.0.0.1:18000`，不停止或复用原服务。基线探针按预期观察到原故障并退出 `0`；这不等于联通验收通过。

## 0-F 最终复验（2026-11-19）

| 门槛 | 状态 | 实测证据 |
|---|---|---|
| 前端 lint、格式、类型、测试、构建 | PASS；旧格式 FIXED | `npm run lint`、`npm run format:check`、`npm run type-check`、`npm run test`、`npm run build` 均退出 `0`；入口测试 1/1，Vite 转换 29 个模块并生成 `dist`。纯格式阶段 TSX 编译输出一致，Chrome CSSOM 确认样式规则和值与 `HEAD` 等价。 |
| 后端依赖、静态、测试、应用初始化 | PASS；开发中的 lint 和类型报错 FIXED | `uv pip check` 35 包兼容；`compileall`、Ruff lint/format、mypy、pytest、应用导入和 OpenAPI 生成均退出 `0`。9/9 测试，10 个 Python 文件。健康成功响应和路由不变。 |
| Uvicorn、Vite、HTTP | PASS | 后端 `127.0.0.1:18000` 与前端 `127.0.0.1:1420` 启动；PowerShell 验证 Starter、`/docs`、`/health`，HTTP 均为 `200` 且健康为 `ok/novelos-api`。原 `8000` 已占用，未接触原服务；默认仍为 `8000`，本轮用 `VITE_NOVELOS_API_PORT=18000` 覆盖。 |
| Chrome 页面、API、CORS 与图标 | FIXED | 真实渲染标题和 CSS；`http://127.0.0.1:1420` 自发获取健康 JSON，显示「API 已联通」，无控制台警告/错误。换到 `http://localhost:1420`，Chrome 拒绝读取，显示「API 未联通」且无绿点。预检允许指定 Origin 的 GET，拒绝非允许 Origin 和 POST 预检；CORS 不代替鉴权。 |
| JSON 请求日志、统一错误、关联 ID | PASS | 真实 HTTP 404 的响应头、错误体和服务端日志均为 `phase0f-smoke`。pytest 夹具验证 422/500、非法 ID 替换和内部信息隐藏；未添加实际故障路由。CORS 预检保留框架的协议响应。 |
| 进程清理 | PASS | 运行探针退出 `0`；Chrome、Vite、Uvicorn 测试进程树清理均退出 `0`，`1420`、`18000` 无监听，原 `8000` 保留。 |

变更范围：前端 `App.tsx`、`styles.css`、`index.html`、`src/vite-env.d.ts`、`public/favicon.svg`；后端 `main.py`、`core/request_boundary.py`、`tests/test_request_boundary.py`；以及本报告和环境审计。[环境审计](NOVELOS_DEVELOPMENT_ENVIRONMENT_AUDIT_V1.md)列出实测命令、故障闭环和重现方法。无新 ADR、技术栈或领域变更。

## 未关闭的风险与下一闸门

- **NOT RUN：** 远程 CI、第二台干净 Windows 主机、依赖安全公告审查。锁定安装沿用 A4 证据。ESLint 停止支持、Starlette TestClient 的 httpx 弃用仍是维护提示；esbuild 安装脚本及 uv PEP 751 提示未阻断本机实测路径，不宣布风险消失。
- **Phase 0 签收结论：** 作者已正式签收 Phase 0，确认 A1–A4 和 0-F 本地应用验收通过；上述未执行项及限制仍保留。0-F 最终复验时，`develop` 为 `985f6af`、`main` 为 `009f910`，暂存区为空，尚未提交。两份清单和两份锁的 SHA-256 与开始时一致，`git diff --check` 退出 `0`。
- **Phase 1 边界：** Phase 0 签收后已完成 Phase 1-A 只读审查；作者随后另行授权 Phase 1-A 至 1-F 实施。真实桌面端 API、数据库初始化/迁移、OpenAPI 类型同步及 WebView2 与 Tauri 构建须由 Phase 1 实测，未由 0-F 代替。
