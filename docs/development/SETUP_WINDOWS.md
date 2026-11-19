# NovelOS Windows 安装与启动指南

**安装待作者确认。** 本页是安装方案和待运行清单，不是已执行记录。只在确定的用户/项目作用域执行；若要写系统 PATH、注册表、系统目录，先单独确认。使用官方 HTTPS 发行、签名或发布哈希；不使用来源不明的镜像、不关闭证书校验，不清除已有版本。使用新开的 PowerShell 验证，不要求为 Node/uv 重启系统。

| 分类及顺序 | 软件、用途与官方来源 | 方式、冲突及重启 | 验证 |
|---|---|---|---|
| A1 | Node.js `24.22.3` x64 LTS 与自带 npm `11.19.1`，前端安装/构建；[官方发行](https://nodejs.org/dist/v24.22.3/) | 优先官方 Windows x64 ZIP 解压至获批目录，通过完整路径调用；使用 MSI 或写 PATH 需单独确认。与已存在的应用内 Node/npm 并列，避免命令解析混用。无需系统重启。 | `node --version`、`npm.cmd --version`、`Get-Command node,npm -All`。 |
| A2 | uv `0.13.9` x64，Python 与依赖管理；[官方二进制](https://github.com/astral-sh/uv/releases/tag/0.13.9) | 优先获批目录的独立归档，不运行会编辑 PATH 的安装脚本，不 `pip install` 到随附 Python。无需重启。 | `uv --version`。 |
| A3 | CPython `3.12.16` x64，后端目标环境；[官方 uv 文档](https://docs.astral.sh/uv/guides/install-python/)与 [Python 分发](https://github.com/astral-sh/python-build-standalone/releases/tag/20261110) | `uv python install 3.12.16` 安装受 uv 管理的解释器，`uv venv` 创建项目环境；不用 `--default`，不替换已有解释器或注册系统别名。与随附 3.12.14 分开。无需重启。 | `uv python find 3.12.16`；在项目环境查询 `python --version`、`sqlite3.sqlite_version`、创建 FTS5 虚表并实测 WAL。 |
| A4 | 锁定的项目包：[npm registry](https://registry.npmjs.org/)、[PyPI](https://pypi.org/) | 同意项目依赖安装后，前端 `npm ci`，后端 uv 锁定同步。隔离到项目、不装全局。不接受版本漂移、证书绕过或误用系统包。无需重启。 | `npm ls --depth=0`、`uv pip check`、下文实际检查。 |
| B | Git 已有 `2.56.1.windows.1`；[Git for Windows](https://gitforwindows.org/) | 本机无需重装；无远端时无需 GitHub CLI。保留现有设置；任何未来 hooks 先审核，默认不安装。 | `git --version`、`git status --short --branch`。 |
| C1 | Rust stable `1.100.0`（候选）/ Cargo；[Rust 官网](https://www.rust-lang.org/tools/install) | Phase 1 前单独批准 rustup 与 `x86_64-pc-windows-msvc`，避免使用 GNU target 或覆盖别的工具链。通常无重启，PATH 变化仅在获准时处理。 | `rustup show`、`rustc -vV`、`cargo --version`。 |
| C2 | MSVC v143、Windows SDK `10.0.26100` 线、WebView2 Evergreen；[Tauri 官方先决条件及安装链接](https://v2.tauri.app/start/prerequisites/) | Phase 1 前单独批准 VS 2022 Build Tools 的桌面 C++ 工作负载和 Windows SDK。可能需要管理员及重启，以安装器提示为准；先验证已发现的 WebView2，不默认重装。 | Developer PowerShell `cl`、SDK include/lib、Tauri 环境信息、真实桌面构建。 |
| C3 | Tauri `2.x`、SQLAlchemy `2.x`、Alembic `1.x`，后续 UI/3D 候选；[Tauri](https://v2.tauri.app/)、[PyPI](https://pypi.org/)、[npm](https://www.npmjs.com/) | 在对应阶段精确锁定，默认非全局；空间 3D 仅通过 ADR-003 验收后入依赖。软件包通常无需重启。 | Tauri `info` 与 dev/构建、迁移往返、窗口/DPI/WebGL、2D 与工作区验收。 |
| D | pnpm、Corepack、独立 SQLite CLI、Docker、Redis、PostgreSQL、全局 UI 生成器、模型/MCP 客户端 | 当前不需要，不安装、不换版本；无需重启。用 Python `sqlite3` 校验实际加载库。 | 不适用，无安装验收；变更阶段需重新评估。 |

## 批准后的项目命令

在项目根目录确认 `git status --short --branch`，再分别打开两个 PowerShell 窗口。下列命令的程序名以独立安装后的 PATH 或批准的完整路径调用；首次严格安装前确认两端锁文件存在并与清单相符。任何一步非零退出都要停止并记录，不能继续宣布通过。

```powershell
Set-Location apps/desktop
node --version
npm.cmd --version
npm.cmd ci
npm.cmd run lint
npm.cmd run format:check
npm.cmd run type-check
npm.cmd test
npm.cmd run build
npm.cmd run dev -- --host 127.0.0.1
```

```powershell
Set-Location apps/backend
uv python install 3.12.16
uv venv --python 3.12.16
$python = '.\.venv\Scripts\python.exe'
uv pip sync --python $python pylock.toml
uv pip check --python $python
if (!(Test-Path -LiteralPath '.env')) { Copy-Item -LiteralPath '.env.example' -Destination '.env' }
& $python -m compileall -q novelos_api tests
& $python -m ruff check .
& $python -m ruff format --check .
& $python -m mypy novelos_api tests
& $python -m pytest
& $python -m uvicorn novelos_api.main:app --host 127.0.0.1 --port 8000
```

本阶段从 `apps/backend` 直接导入源目录，不需执行 editable 安装。现有 `pylock.toml` 是用随附 CPython 3.12.14 + pip 26.2.2 解析的 Win x64 PEP 751 锁。先在目标 3.12.16 使用 uv 验证原锁；若安装不兼容或清单变动，再在获批后用 `uv pip compile pyproject.toml --extra dev --python-version 3.12.16 --output-file pylock.toml` 走公开 PyPI 按目标重锁并审查差异，不用未锁定安装代替。其他平台不是本阶段承诺。首次格式检查若指出 Starter 遗留格式，单独审查和提交纯格式变更，不放宽检查掩盖失败。

## 联通验收

1. 确认启动不占用已有服务；访问 `http://127.0.0.1:1420/`，验证显示 Starter 页面，访问 `http://127.0.0.1:8000/docs`。用 `Invoke-RestMethod http://127.0.0.1:8000/health` 确认返回 `status=ok` 和 `service=novelos-api`。
2. PowerShell 两个 URL 都能访问不等于浏览器跨源能联通。实际记录 Origin 和跨源结果；Starter 无前端健康请求也未配置 CORS。不要绑定 `0.0.0.0` 或使用通配权限冒充联通；Phase 1 以真实 UI 请求和端到端契约作最终门槛。
3. 记录各命令返回值、Windows/运行时/锁文件版本与 Git 状态。必要时在普通开发 PowerShell 复测网络；排查组织代理与官方源，保留 TLS 校验，不添加未授权代理或证书。Phase 1 用真实 WebView2 与本地数据库再验收。

## Phase 1：Windows 桌面开发模式

先确认 x64 MSVC Rust/Cargo、C++ Build Tools、Windows SDK 和 WebView2 已安装。使用项目锁文件同步依赖，然后从 `apps/desktop` 运行 `npx.cmd --no-install tauri info` 和 `npm.cmd run contracts:check`。以下命令从对应目录在三个独立终端执行；不要占用已有监听端口。

```powershell
# apps/backend：隔离数据库；服务启动不隐式迁移
$db = Join-Path $env:TEMP ("novelos-phase1-" + [guid]::NewGuid() + ".db")
$env:NOVELOS_DATABASE_URL = "sqlite:///" + $db.Replace('\', '/')
$env:NOVELOS_FRONTEND_PORT = '1420'
$python = '.\.venv\Scripts\python.exe'
& $python -m alembic -x "db=$env:NOVELOS_DATABASE_URL" upgrade head
& $python -m uvicorn novelos_api.main:app --host 127.0.0.1 --port 18000
```

```powershell
# apps/desktop：Vite
$env:VITE_NOVELOS_API_PORT = '18000'
npm.cmd run dev
```

```powershell
# apps/desktop：Windows WebView2 窗口
npx.cmd --no-install tauri dev --no-watch -- --locked
```

窗口加载 `http://127.0.0.1:1420`，开发页面 CSP 只允许约定的本机连接。用 Tab 和 Enter 验证导航；观察 `API 已联通`、实际 `/api/v1/health`、CORS 和关联日志；停止本轮后端后重开窗口验证 `API 未联通`。关闭窗口后分别停止本轮 Vite 和 FastAPI。生产安装包、内嵌 Python 启动及发布版的本机 API 联通不在本阶段范围内。
