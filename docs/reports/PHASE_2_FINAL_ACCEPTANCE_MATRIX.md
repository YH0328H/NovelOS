# Phase 2 验收矩阵与剩余工作交付

2026-11-20。**未通过正式阶段验收**。已完成本机 Windows x64 未签名 QA 包同机字节级复建及新版包的安装、升级和卸载实测；正式签名、洁净机及生产权限验收仍未完成。以下“通过”不代表项目负责人或架构验收签字。

| 工作包 | 已实现 / 已自动化验证 | 真实环境验证 / 剩余限制 |
|---|---|---|
| P2-09 单目标和多目标 | 同一作者、作品、分支内可将正史和受保护记忆锁成一个高风险提案。成员各自绑定基准、前后内容和摘要，另有聚合摘要。成员不可单独执行。执行前验证全部成员；第二个成员插入失败时，第一个成员的写入也回滚。验证过期、陈旧版本、重复执行、审批与执行分离。 | 真实 Windows WebView2 使用合成档案完成双目标审批、执行、拒绝和撤销。过期用注入时钟验证真实 SQLite 和 IPC 分发，未在 WebView2 等候 24 小时。任意对象列表、跨分支合并、永久删除继续默认禁止，不能借双目标接口执行。 |
| P2-10 数据目录与恢复 | `0005` 为新库版本；现有 `0003/0004` 不自动迁移。`prepare_upgrade` 从备份恢复到新目录后升级。独立的 SQLite 指针事务在已校验候选库、作者和当前版本并成功备份之后切换；同一守卫阻止应用在线切换。损坏库、预期版本不符、持锁时拒绝。验证切换及回退、原库未被覆写。 | 合成数据上通过；未对真实作者库升级或切换。SQLite 容量耗尽测试是限定页数的实际 `SQLITE_FULL`，未写满系统盘。 |
| P2-10 强制终止 | 自动化使用真实 Python 后端子进程：成功保存后强制终止，再启动，旧凭据无效且已提交数据仍存在。 | 真实 Windows Tauri/WebView2 宿主被强制终止后重启，已提交草稿与三种审批终态仍可读取。未在提交中途强杀生产二进制或模拟断电。 |
| P2-10 发行 | 锁定构建入口生成 Windows x64 当前用户 NSIS 包，内嵌 SHA-256 清单；修复后独立装配两次，宿主、全部 524 个后端文件及未签名安装器均一致。 | 修复后的未签名 QA 包已在真实 WebView2 通过安装、0.1.0 → 0.1.1 原位升级及卸载。后端篡改、缺失和额外文件均拒绝启动会话；卸载保留原数据。证书、跨主机洁净构建、生产 ACL/进程隔离及无预装 WebView2 主机未验证。 |
| P2-11 会话及隔离 | 后端及先前回归覆盖会话、Author/Project/Branch 校验、普通写入和版本历史、审批事务；新增真实子进程在合成 SQLite 写事务提交前被强杀的回滚测试。 | 真实 WebView2 走通双窗口、作品和分支、草稿保存、快照、恢复版本、审批和强制终止重启。未签名安装版验证会话、草稿写入、升级后重建会话及读取。签名版全链路、生产进程提交中途强杀和持续压力仍未验收。 |

## 可复现验证

### 作品归档与恢复编辑

- 新建作者库使用 `0006_project_archive`。旧版库继续按原版本打开，不自动升级；归档功能须先使用既有备份和候选目录流程升级，再受控切换。归档和解除归档需要显式确认、作者写会话和匹配的项目版本；状态、版本、审计和 Outbox 同事务提交。归档保留全部分支和历史供读取，在写事务内拒绝新的元数据、草稿、素材和审批写入。独立分支归档未开放。
- 后端全量 41 项通过（1 个既有弃用警告），Ruff、mypy、前端生产构建及 ESLint 退出 0。真实 Windows WebView2 debug 宿主执行 `node apps/desktop/scripts/smoke-desktop-identity.mjs --archive` 退出 0：保存草稿、确认归档、只读读回、解除归档并保存下一版本。备份与恢复到独立目录使用合成数据验证，未迁移真实作者库，未构建包含本功能的发行包。

### Windows 私有后端进程回收

- 宿主将私有后台绑定到由宿主持有的 Windows Job。进程绑定失败时终止子进程并拒绝建立会话；正常退出仍优先关闭输入管道。该变更限制进程生命周期，不改变后台账户、目录 ACL 或审批权限。
- `cargo test --locked --offline --features custom-protocol backend_job` 一项通过：测试子进程的输入仍打开时，关闭 Job 即回收子进程。锁定离线桌面构建和 `node apps/desktop/scripts/smoke-desktop-identity.mjs --backend-job` 均退出 0：真实 WebView2 debug 宿主使用合成数据保存草稿，测试观察到私有 Python 子进程 PID，强制终止宿主后该 PID 消失；新宿主未继承会话，重新建立会话后读回版本 1。未验证签名包、生产安装目录权限或写事务提交中途强杀。
- `NOS_VERIFY_BACKEND_JOB=1` 时，`windows-installer-lifecycle.mjs` 额外核对活跃后台 PID 的可执行文件位于 QA 安装目录，并确认强制终止宿主后该 PID 退出。未签名 QA 标识 `job023b9e44` 的 0.1.0 → 0.1.1 实测退出 0：首次安装和升级均核对宿主及 524 个后端文件，升级后以新会话读回草稿，卸载后合成作者库逐字节不变。证据 `.cache/windows-release/lifecycle-job023b9e44-0d5a0494/result.json`。本项通过仅证明本机安装版的进程回收，不证明生产目录 ACL、签名版或事务提交中途强杀。

### Windows QA 安装器同机复建

- 固定同一份暂存内容重复打包，脚本差异只有资源目录创建顺序。独立暂存两次时，仅排序仍未消除差异：NSIS 压缩内容另有宿主文件时间差，Tauri 打包步骤刷新了宿主修改时间。构建入口现在校验整个目录指令块与暂存文件一致、固定排序、校验宿主内容未变，随后重设宿主修改时间并在隔离目录编译最终未签名包。模板异常时拒绝出包。
- `test-build-windows.py` 两项通过。完整独立构建 `stablef7df1a20-a` 与 `stablef7df1a20-b`、`compare-windows-payloads.mjs` 均退出 0，实际核对宿主和 524 个后端文件一致，安装器 SHA-256 同为 `beef603a576a9f5fe4d4cb85d7a4e034ec9ee389d07419a98f9f2217abd68545`。该结论限本机与现有锁定工具链。当前用户和本机证书存储均未发现未过期且具有私钥的代码签名证书；未采购、签名或发布。
- 修复后的包以隔离 QA 标识 `stablef7df1a20` 实测安装、原位升级、卸载，退出 0；证据 `.cache/windows-release/lifecycle-stablef7df1a20-31c58080/result.json`。两次落盘均核对宿主及 524 个后端文件。升级后会话可重建，草稿及 PNG 字节保留。拒绝修改、缺失及额外后端文件，原文件恢复后正常，卸载后合成作者数据库逐字节不变。

### 本批收尾结果（2026-11-20）

- **桌面新增能力**：分支素材列表对前 8 项尝试读取，仅为 JPEG/PNG 生成最长边 96 px 缩略图，继续走有分支授权的 `asset.read`；失败和非图片沿用占位。草稿页只允许导出已保存版本，由授权的 `draft.read` 读取指定版本并下载 UTF-8 Markdown。草稿保存提示音每窗口默认关闭，主动开启后成功与失败走不同临时程序音，不影响写入、不打包 Design 候选音效。
- **本机真实 WebView2，合成数据**：前端生产构建、变更组件 ESLint、离线 Tauri debug 宿主构建、`node apps/desktop/scripts/smoke-desktop-identity.mjs --closeout` 均退出 0。以 `NOS_MEDIA_FIXTURES` 指向 Design Master 包 `fixtures`，在隔离档案中确认 PNG 缩略图解码且最长边不超过 96 px，实际下载的版本 1 Markdown 与保存正文 UTF-8 字节一致，默认不启动振荡器，开启后成功保存启动一次真实 Web Audio 振荡器。未实测物理声音输出或失败音；不等同于安装版重新验收。既有 40 项后端、4 项前端及安装生命周期证据保留，未重跑。
- **交付缺口**：核心与作品的 WebView2 基础绘制不等于正式材质、定位、帧时间和同对象 2D 回退验收。四域仍是联调素材，正式重导及接入、图标槽位的正式资源启用、品牌署名与再分发记录仍未关闭。保留现有占位。雾港航线已有五格式导入/预览、本轮 PNG 缩略图和已保存草稿 Markdown 下载；没有验证 AI 内容生成、成品导出、发布采集或完整空间闭环。
- **历史安装器判定**：修复前同版 NSIS 整包 SHA-256 不同，即使暂存宿主及 524 个文件一致。实际落盘与生命周期证据仅对应当时测试的包。当前同机复建证据见上节；正式签名、签名包生命周期、洁净主机以及生产 ACL、进程隔离、生产提交中断和持续压力仍缺实际证据。

### 媒体接入与安装构建补验

- `asset.import`、`asset.read` 走现有私有桌面 IPC，按作者、作品、分支和版本校验；单文件上限 1 MiB，不提高管道帧上限，不开放 HTTP 或文件路径读取。导入复用普通素材事务与审计，预览在切换范围或退出素材页时释放本地对象地址。回归覆盖只读会话写入拒绝、跨作品及分支读取拒绝、错误输入和导入重放。
- 在已离线重建的 Windows debug Tauri 宿主中，用 `NOS_MEDIA_FIXTURES` 指向 Design Master 包的 `fixtures` 目录，再执行 `node apps/desktop/scripts/smoke-desktop-identity.mjs --workspace`。合成「雾港航线」的 JPEG、PNG、MP4、WAV、OGG 五件通过真实 WebView2 导入与解码，跨分支拒绝；强制结束重启后五条素材记录、草稿版本和审批终态仍在。测试助手按进程和窗口标题关闭两处测试窗口后，宿主正常退出；脚本退出 0。未验收缩略图、音效触发、成果生成与导出或签名安装版媒体链路。
- `node apps/desktop/scripts/compare-windows-payloads.mjs .cache/windows-release/qa-i .cache/windows-release/qa-j` 退出 0：实际逐文件核对 524 个暂存后端文件均匹配各自清单，两份宿主和暂存内容一致，安装器哈希不同。该检查只能证明暂存内容一致，不证明安装器字节一致或两份安装器行为等价，不能替代洁净环境及签名包生命周期测试。
- 新增媒体后的未签名 QA 构建 `qa-media-a` / `qa-media-b` 均退出 0。以新隔离标识 `p2media1120` 实测安装、0.1.0 → 0.1.1 原位升级、重新建立会话、草稿和「雾港航线」PNG 逐字节读回、后端篡改/缺失/额外文件拒绝及卸载保全数据库。首次安装和升级均核对落盘宿主及 524 个后端文件。验收脚本退出 0；证据 `.cache/windows-release/lifecycle-p2media1120-fb4a4f23/result.json`。后端完整回归 40 项通过（含媒体隔离断言，1 个既有警告），前端构建、lint、格式及 4 项测试通过。这不是签名安装包或洁净主机实测。

### 本轮 Windows 构建与故障演练

- Windows x64、CPython 3.12.16、现有 Rust/MSVC、Tauri 2.12.6 CLI 和 Tauri 下载并校验的 NSIS 3.13。使用 [构建入口](../../apps/desktop/scripts/build-windows.py)，从既有 Python 运行时和哈希锁定的五个 wheel 离线装配私有管道后端；没有启动 HTTP 服务。SHA-256 清单编入宿主，不随资源文件一起替换。它检测启动前文件变化，不代替 Authenticode，也不防御能够替换宿主或在校验到启动之间写入安装目录的攻击者。
- 在已初始化 MSVC 的终端运行 `apps/backend/.venv/Scripts/python.exe apps/desktop/scripts/build-windows.py qa-i --qa-id p2r314 --uv <uv.exe> --uv-cache <缓存目录>`。同参数使用新输出名 `qa-j` 复建；升级版本加 `--qa-version 0.1.1`，用 `qa-k`。输出在 `.cache/windows-release/`。均退出 0；宿主 SHA-256 为 `c96aa659e1b26df7a5a13d686fbcec5c0678f19cd17aabe706e5d30041b59561`，清单为 `26ec9cd6e8b007b0fc2e170df49c1278b0c2dceef79bc9f5f43a411a98ee3b54`。安装器分别为 `a00575756cbc9da6ba76f338c91110b116844acdb17675a23f60ea9adca8cba5` 和 `615fe4fd2e660e235182d953ed3c3099aa36575a4dfbfb2ae194ec5831b3fc3e`；固定生成脚本目录顺序仍不一致，未保留该试验步骤。
- 用 [安装生命周期脚本](../../apps/desktop/scripts/windows-installer-lifecycle.mjs) 依次传入全新 QA 后缀、同后缀旧版和升级版安装包。`p2r314` 实测退出 0，证据位于 `.cache/windows-release/lifecycle-p2r314-*/result.json`。安装后保存合成草稿；强制退出宿主；原位升级后重新建会话并读回草稿；修改、移走或增加后端文件时拒绝；恢复后草稿可读；卸载移除宿主和后端，作者数据库逐字节不变。生产数据库未改动。安装包实测 `NotSigned`；未生成或发布签名包。QA 路径要求 WebView2 已安装。
- 后端全量回归 `python -m pytest -q --basetemp ../../.cache/p2-release-final-tests`：40 通过，退出 0，1 个既有弃用警告。首次 38 通过、1 失败定位到 Windows 深目录恢复审计；将临时库移至候选目录的父目录，仍在同一文件系统校验后以硬链接发布，复测通过。独立 SQLite 子进程在提交前被终止，原库和回滚副本通过完整性检查，未提交数据未留存。这不等同于生产应用提交中途强杀或真实断电。SQLite `SQLITE_FULL` 为容量限额故障注入，不等同于写满物理磁盘。
- 本轮 Ruff 检查、Rust `fmt`/`clippy`、前端类型、lint、格式、契约、生产构建及 4 项 Node 测试退出 0。安装生命周期独立于 Node 单元测试执行。

### 前轮证据

- 后端虚拟环境，`apps/backend`：`python -m pytest -q --basetemp ../../.cache/p2-final-213`，39 通过，退出 0，1 个既有 Starlette/TestClient 弃用警告。四个并发线程提交同一执行命令 12 次，只产生一次执行事件和两条目标版本。`ruff check novelos_api tests migrations`、`mypy novelos_api` 通过。
- 桌面 `apps/desktop`：`npm run build`、`npm run lint`、`npm run format:check`、`npm run contracts:check`、`npm test` 通过；4 项 Node 测试通过。私有桌面契约单独更新，未增加 HTTP 写端点。
- Rust `apps/desktop/src-tauri`：既有 MSVC 和 Rust 工具链，`cargo fmt --check`、`cargo build --offline --locked --features custom-protocol`、`cargo clippy --offline --locked --features custom-protocol -- -D warnings` 通过。此为 debug 桌面可执行文件，不是安装包。
- 从桌面目录执行 `node scripts/smoke-desktop-identity.mjs --workspace`，退出 0。每次新建合成档案；验证真实 WebView2 界面和私有后台，而非 Mock。

## 数据迁移、备份及回滚操作

**Windows 长路径回归（2026-11-20）**：本机后端使用合成库验证了 279 字符候选数据库路径：备份、恢复到新目录、审计、受控切换、应用数据层读写及重开、拒绝覆盖已有候选和切回原库。合成源数据库逐字节保持不变。后端全量 46 项通过（一个既有弃用警告），Ruff 和 mypy 通过。未改系统长路径设置，未验证签名包或真实作者库。

**目前仅在经过授权的隔离目录执行。** 桌面宿主使用应用本地数据目录下的 `identity`，默认库为 `authors/<author UUID>/projects.sqlite3`。请完整退出桌面及后台，保持独立备份仓库不嵌套在源库或候选库内；不能把备用库覆盖到默认路径。

1. 在关闭应用的维护窗口，从实际活动世代使用 `backup(live, repository)`，或使用 `prepare_upgrade(live, repository, candidate)` 生成升级副本。候选库必须是未占用的 `authors/<author UUID>/recovery/<新 UUID>`，其父目录事先存在；验证并记录备份 UUID。普通恢复使用 `restore(repository, backup_id, candidate)`。
2. 用 `switch_workspace(profile, author, expected, destination, repository)` 受控选择。`expected` 必须等于当前世代，`None` 代表原库；`destination` 为候选世代 UUID。此操作先核对 SQLite 完整性、外键、草稿及提案摘要，再检查候选所属作者，并备份当前活动库。任何一步失败不会更改指针。返回的 UUID 标识切换前独立快照。
3. 重新启动并验证作者、项目、分支、版本及提案可读。如需回退，关闭应用，交换当前与目标世代，目的地 `None` 即回到原库。回退前仍会保存当前分支的数据快照；不会把回退期间新增的数据合并到旧库。不得删除原库、候选库或独立备份作为回退步骤。

## 文件、Git 和放行条件

- P2-09：新增 `0005_proposal_batches.py`、更新 State Manager/SQLite/私有 IPC、审批页与共享类型；新增 `test_phase2_final.py`，扩充 WebView2 烟测。P2-10：`workspace_selection.py`、现有迁移与恢复工具、后端进程守卫和故障测试。
- 分支 `codex/phase2-project-foundation`，HEAD 为 `e9309bec96c0217c4b65e83a386ed5eff84caf25`。无暂存、提交、推送、合并或发布。工作区保留已有与本次未提交改动，两份保护报告指纹未变。此前认证后通过 `git ls-remote` 核验 GitHub `develop` 当时指向同一文件基线；本轮未重新查询远端。
- **环境阻塞**：正式签名验收需要获授权的签名身份。**待工程验证**：洁净 Windows 主机与 WebView2 依赖策略、跨机复建、生产 ACL 及进程隔离、签名包安装生命周期、生产应用提交中断及持续压力。**需负责人决策**：签名环境授权；跨分支合并、永久删除等如拟开放，须单独定义授权、受保护目标和恢复策略，现状保持拒绝。
- **Phase 3/MVP 启动清单**：先审查发行安全与受控恢复、关闭未验证验收项并取得阶段签字；再按既定规范接入知识、故事领域、Gateway 与真实模型工作流。本轮未启动 Phase 3。
