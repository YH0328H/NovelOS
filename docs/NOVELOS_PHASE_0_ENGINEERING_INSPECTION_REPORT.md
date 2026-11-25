# NovelOS Phase 0 工程检查报告

**检查日期：2026 年 11 月 19 日｜状态：检查完成，Phase 0 尚未启动、未验收。**

**结论：现有目录是应当保留的前后端 Starter，不是已验证可运行的工程基线。** 先确认 Git 来源，再固定工具链、锁定依赖，在干净环境跑通检查。无需重写工程，也无需删减设计模块。本轮仅新增本报告；未修改源码、规范、依赖或仓库配置。

**检查依据：** 已完整阅读 [01 工程实施总方案](specifications/01_NOVELOS_ENGINEERING_IMPLEMENTATION_PLAN_V1.md)、[02 工程参考附录](specifications/02_NOVELOS_ENGINEERING_REFERENCE_APPENDIX_V1.md)、[03 技术雷达与研究索引](specifications/03_NOVELOS_FRONTIER_THEORY_AND_TECHNICAL_INDEX_V1.md)、[04 完整系统设计](specifications/04_NOVELOS_COMPLETE_SYSTEM_DESIGN_V1.md)、[05 核心子系统详设](specifications/05_NOVELOS_CORE_SUBSYSTEM_DETAILED_DESIGN_V1.md) 和 [06 开发任务书](specifications/06_NOVELOS_AI_CODING_AGENT_DEVELOPMENT_TASKBOOK_V1.md)。以 01/06 确定阶段，以 04/05 确定产品边界和实现契约；02/03 不直接转化为依赖清单。核心设计有冲突时，先提交架构决策记录（ADR），经作者确认后再实现相关部分。

## 一、项目结构检查

| 位置 | 现状 |
|---|---|
| `apps/desktop` | 有独立包清单、Vite/TypeScript 配置、HTML 入口和 React 页面；目前实际是 Web 骨架，没有 `src-tauri`。 |
| `apps/backend` | 有 `pyproject.toml`、`novelos_api/{api/v1,core}` 和 `tests`；尚无领域、应用服务或持久化实现。 |
| `packages/shared-types` | 只有 README，不是可导入的共享包。`api-contracts`、`ui-components` 均未建立。 |
| `docs` | 六份正式文档齐全，以[规范索引](specifications/README.md)为入口；[上层索引](README.md)仍指向旧文件名。应修正导航，不改写正式设计。 |
| 根目录 | 有单仓库目录布局，但无统一工作区配置、根级命令、`scripts` 或 CI 配置。`.git` 不存在；`git status --short --branch` 返回 `not a git repository`，无法确认分支、历史或未提交改动。 |

## 二、现有代码与技术栈检查

| 范围 | 源码证据与判断 |
|---|---|
| 前端 | [包清单](../apps/desktop/package.json)声明 React `^19.0.0`、TypeScript `~5.7.2`、Vite `^6.0.0`、`@vitejs/plugin-react: latest`；只有 `dev`、`build`、`preview`，其中 `build` 先执行 `tsc -b`。[TS 配置](../apps/desktop/tsconfig.json)为严格模式、检查范围只有 `src`；[Vite 配置](../apps/desktop/vite.config.ts)固定开发端口 `1420`，冲突时退出。 |
| 页面 | [App.tsx](../apps/desktop/src/App.tsx)以普通 CSS 渲染静态导航和引导卡片，无路由、点击业务行为、后端请求或右侧上下文面板。“系统基础界面已启动”是固定文本，不代表后端在线。 |
| 后端 | [包清单](../apps/backend/pyproject.toml)声明 Python `>=3.12`、FastAPI、Uvicorn、Pydantic v2 和 pydantic-settings；开发依赖有 pytest、HTTPX、Ruff。[应用入口](../apps/backend/novelos_api/main.py)直接创建模块级 FastAPI 实例，显式应用路由只有 `/` 和 `/health`；没有应用工厂、统一错误结构、关联日志或数据库生命周期。 |
| 配置与测试 | [配置类](../apps/backend/novelos_api/core/config.py)定义 `NOVELOS_` 前缀、`.env` 和相对 SQLite URL，但应用入口未接入该配置，也没有打开数据库。[唯一现存测试](../apps/backend/tests/test_health.py)仅断言 `/health` 的 HTTP 200 和 JSON，不验证数据库或两端联通；无前端自动化测试。 |

## 三、设计与代码差距

| 阶段 | 缺口与处理边界 |
|---|---|
| Phase 0：工程基线 | 缺可复现的运行时与依赖锁定、统一检查命令、环境模板、基础 CI，以及可测试的日志、错误和 `correlation_id` 约定。本阶段补工程基础，不开发创作业务。 |
| Phase 1：运行基础 | 缺 Tauri 2、路由和基础布局、两端健康联通、配置与生命周期、SQLAlchemy 2 / Alembic / SQLite + FTS5、OpenAPI 契约和类型同步。`/health` 未加版本前缀，与 05 §11 建议不同；Phase 0 保留现有烟测，Phase 1 确认是否保留兼容别名。三栏工作台、Tailwind CSS 和 shadcn/ui 按基础界面任务推进；Tiptap、Zustand 和 TanStack Query 按实际编辑与数据交互任务分步接入。 |
| Phase 2–4：作品与创作 | 缺 Author / Project / Branch、作品持久化与隔离、Creative Engine、Intent / Blueprint，以及人物、世界、剧情和章节。作品归属、分支语义、隔离测试和版本随首批相关业务确立，不以 UI 筛选代替隔离。 |
| Phase 5–6：智能与治理 | 缺 Model Gateway、Central Orchestrator、Policy Engine、DAG 调度、Agent Runtime、CIE、Writer、Memory、Proposal、审批、Project State Manager、审计和 Outbox。逐步落地；不可因完整治理晚于写作能力而先开放未授权的正式写入口。 |
| Phase 7 与后续 | 缺预算、任务质量、成本统计、Command Center、发布验收，以及完整知识、经验/风格和扩展能力。保留设计范围，按 MVP 逐步交付；Phase 0 不引入云同步、微服务、消息中间件、复杂向量/图检索或第三方 Agent 核心框架。 |

**实施红线：** 本地优先、单用户优先、七层边界与模块化单体；框架、数据库和模型 SDK 不侵入领域；模型经 Model Gateway；Project 默认隔离；Agent、Skill、Tool、Workflow 职责独立；Draft、Proposal、Canon、Memory 分离；正式数据只经 Project State Manager 写入；自主权与操作权限分离，Creative Advisor 私有输出默认隔离，不静默降低质量门槛。

## 四、开发环境与验证记录

| 检查 | 实际结果 |
|---|---|
| Windows 工具 | `git --version` 返回 `2.56.1.windows.1`；`node --version` 返回 `v24.22.3`，来自 Codex 自带运行时，不是项目固定版本。`npm`、`corepack` 未在当前 `PATH` 找到。发现 `pnpm.cmd`，但 `pnpm --version` 访问 `AppData` 时返回 `EPERM`，未确认可用版本；不据此断言普通终端同样失败。 |
| 前端配置和依赖 | Node 成功解析两份 JSON 配置。React、Vite、TypeScript 和 React 插件均无法从前端目录解析，返回 `MODULE_NOT_FOUND`。未发现项目 `node_modules` 或前端锁文件。JSON 可解析不等于类型检查或构建通过。 |
| Python 与 SQLite | 当前 `PATH` 未找到 `py`、`python`、`python3`、`uv`、`pip`、`ruff` 或 `pytest`；项目未发现虚拟环境或后端锁文件。项目可用 Python、其 SQLite 版本与 FTS5 均未确认。 |
| Windows 桌面先决项 | 标准系统目录发现 WebView2 版本目录 `157.0.4341.60`，仅为安装线索。当前 `PATH` 未找到 `cargo`、`rustc`、`cl`；标准路径未找到 `vswhere`，Rust/MSVC 可用性仍需 Phase 1 实测。 |
| 未执行项 | 未安装依赖；未执行 pytest、Ruff、前端 lint、类型检查、构建、服务启动、HTTP 联通、CI、SQLite/迁移或 Tauri 打包。本轮仅做静态检查、工具探测和 JSON/模块解析，**没有应用测试或构建通过记录**。 |

## 五、Phase 0 任务拆解与退出门槛

以下是确认后的实施顺序，均未执行。建议保留 README 的 npm 路径，评估使用 `npm workspaces` 和根锁文件；后端优先评估 `uv` 或另一种能锁定传递依赖的单一流程。以兼容验证决定具体版本，不照搬 Codex 随附工具，也不使用浮动 `latest`。

| 顺序 | 交付 | 验收条件 |
|---|---|---|
| P0.1 版本基线 | 确认正式 Git 来源或从 Starter 新建；保留目录和已有文件，确定根级命令入口，修正规范索引。 | 在正确仓库可检查 Git 状态和变更；不覆盖源文件，不引入无用途的空包。 |
| P0.2 工具链与锁定 | 固定 Node、单一 JS 包管理器、Python 3.12+ 中选定的具体版本及其依赖工具；生成锁文件，去掉插件 `latest`，验证插件、Vite、Node 的组合。 | 从干净 Windows 环境按文档执行锁定安装，不改写锁文件；记录实际版本和安装结果。 |
| P0.3 配置与诊断 | 提供统一 README、PowerShell 启动/检查步骤、无密钥 `.env.example` 与忽略规则；以最小基础代码统一日志、错误与 `correlation_id`。应用工厂及完整配置/生命周期留 Phase 1。 | 健康响应兼容；错误及代表性未处理异常返回 `code`、`message`、`details`、`correlation_id`，能关联同次请求日志，不泄露密钥或异常详情。 |
| P0.4 检查与冒烟 | 从根入口提供前后端 lint、format/check、type-check、test；补最小前端冒烟测试，保留并执行后端健康测试，执行前端生产构建。 | 命令实际运行、失败返回非零；人工启动 Vite 和后端，核对首页、现有 `/health` 与 `/docs`。两端各自启动不等于桌面联通。 |
| P0.5 CI 与交接 | 如仓库平台允许，建立使用相同锁定安装与检查命令的 CI；记录输出、限制与回滚点。 | 附干净环境结果与人工验收记录。有 CI 附实跑结果；无 CI 说明原因，保留等效本地入口并标记远端验证未完成。 |

**退出条件：** 新环境能复现安装；两端基础检查和测试、前端构建、人工冒烟有真实结果；模板和提交内容不含真实密钥；失败及未验证事项明确记录。未达条件不关闭 Phase 0。Tauri 开发模式、SQLite/Alembic 初始化和迁移、桌面端到后端健康请求属于 Phase 1 的独立验收。

## 六、技术风险与待确认事项

| 确认时点 | 风险或冲突 | 建议，均未实施 |
|---|---|---|
| 启动前 | 没有 Git 历史，README 所用 npm 和后端工具当前不可用；`latest` 插件配 Vite `^6` 有兼容性和安装漂移风险，未证实实际安装冲突。 | 先确认正式仓库/分支，或明确允许从 Starter 初始化；采用唯一依赖管理流程。建议 Windows 为首个验收平台，确认是否需同期覆盖其他系统。 |
| Phase 0 文档 / Phase 1 实施前 | 根 README 将 SQLAlchemy/Alembic 放到 Project Domain，01 §12、06 §6 则放在 Phase 1；05 §11 的健康路由也与实现不同。 | Phase 0 修正文档的阶段表述；Phase 1 确认健康路由兼容和 OpenAPI 类型生成方式，避免两套手写 API 类型。 |
| 正式写入设计前 | 05 §2 把作者审批放在 State Manager 和版本/事件之后；01 §6、05 §9/§13、06 §11 要求审批先于正式写入，并区分 `Approved` 和 `Applied`。04 §12 的简图也易被读成拒绝或延期后可直接应用。 | 提交 ADR：区分草稿/提案记录与正式提交。建议审批通过后才由 State Manager 校验权限及版本，在事务内完成正式写入、版本、审计和 Outbox；事务成功后才能视作 `Applied`，拒绝/延期不得直接应用。未获批，不实现有争议的正式写链路。 |
| Phase 2–4 写模型设计前 | 06 §7–9 要求作品 CRUD、已确认 Blueprint 和 Story 版本/审计；完整审批与正式提交安排在 Phase 6。 | 用 ADR 界定作者直接操作、草稿持久化、蓝图确认和正式 Canon，确认早期是否需最小 State Manager 写入边界。Phase 6 补全审批、事务应用和回滚；不设临时 Canon 旁路。 |
| Phase 3 设计前 | Phase 3 要交付方向提案，真实 Provider 集成在 Phase 5；直接调用供应商 SDK 会绕开 Model Gateway，固定假数据也不能冒充生成能力。 | 确认 Phase 3 可否采用明确标注的离线/确定性实现验证流程，或另行批准提前定义最薄模型契约；真实模型与质量单独验收。 |
| Phase 1 设计前 | 相对 `.env` 和 SQLite 路径可能随进程工作目录变化；后端进程、端口与本地访问边界未定义。FTS5 可用也不保证中文检索效果。 | 明确数据目录、启动退出、端口冲突处理、loopback 与访问控制；用目标 Python 记录 SQLite 版本并实际建 FTS5 虚表。检索阶段用中文语料验证切词与召回。 |
| 发布计划前 | 01 将打包纳入 Phase 7，而 06 的 Phase 7 验收没有明确安装包验证。 | 保留 01 的发布门槛，确认目标平台并验证安装、启动、卸载和数据保留；不以 Web 构建代替桌面打包。 |

**请先确认：** 以哪个 Git 仓库和分支为基线，或是否允许以当前 Starter 建库；是否同意 Windows 优先、沿用 npm 路径并用锁文件安装，以及以上 Phase 0 范围。其余 ADR 在相关阶段开始前分别确认，不阻塞与之无关的 Phase 0 工作。收到确认前不开始实施。
