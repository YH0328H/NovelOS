# NovelOS Phase 1 正式签收与归档

**当前远程备份状态：已完成。** 下文初次归档的阻塞记录保留供追溯，最终结果以「GitHub 远程备份复验」为准。

2026-11-19（Asia/Shanghai）。**作者已正式签收 Phase 1-A 至 1-F，本地工程及 Windows 桌面集成验收通过。GitHub 备份未完成；Phase 2 未获授权。** 签收对象为 `develop` 上的工程基线 `6bc0206ecd1e9f66028914a688dc5bfc09ac8559`；本次仅提交签收与归档文档，验收代码不变。

## 验收索引

| 阶段 | 结果及证据入口 | 完整提交 SHA |
| --- | --- | --- |
| 1-A | 本地基线与 Phase 0 回归通过；[基线报告](NOVELOS_PHASE_1_A_BASELINE_REPORT.md)、[Phase 0 签收与验收证据](NOVELOS_PHASE_0_FINAL_READINESS_REPORT.md) | `524400a09bf8b3139bda99a7f5ba9e86d7eb4721` |
| 1-B | 应用工厂、生命周期、CORS 正反例、健康路由与请求关联；[后端报告](NOVELOS_PHASE_1_B_BACKEND_REPORT.md) | `568657bd58f85a610c0267e499900ce415d5780c` |
| 1-C | 独立 SQLite 库显式升级、重复升级、降级、再升级及文件释放；[数据库报告](NOVELOS_PHASE_1_C_DATABASE_REPORT.md) | `5b1a1f8d3040c311299fc09de7c124a8ba6b5df6` |
| 1-D | OpenAPI 与 TypeScript 连续生成一致，接口契约与漂移校验通过；[契约报告](NOVELOS_PHASE_1_D_CONTRACT_REPORT.md) | `325879b6edf45d5f5d546ac0750d7c2622c53c12` |
| 1-E | 锁定的 Windows 原生构建与最小权限桌面壳通过；[桌面报告](NOVELOS_PHASE_1_E_DESKTOP_REPORT.md)、[Windows 复验步骤](../development/SETUP_WINDOWS.md) | `334b2fe275814979814fdbe4028abcf72b81ae19` |
| 1-F | 真实 Tauri/WebView2 渲染、键盘导航、在线与离线、CORS、关联日志、迁移和退出通过；最终前端 2 项、后端 16 项测试通过；[最终验收报告](NOVELOS_PHASE_1_FINAL_ACCEPTANCE_REPORT.md) | `6bc0206ecd1e9f66028914a688dc5bfc09ac8559` |

Phase 0 三组基线提交依次为 `806b03511dabeb4d271235a029f74f2dbf623bb0`、`79acac75e85eea4b09545dc02e89c9a39828a2e9`、`f82e40a064dabb88f8257713eef13ac104b49504`。`fix/phase0-acceptance` 保留在最后一组，`feature/phase1-foundation` 保留在已验收工程基线。`main` 保持 `009f910b8e6ee62adefe3a6aa18b4be50d100f74`。归档提交的完整 SHA 可用 `git log -1 --format=%H -- docs/reports/NOVELOS_PHASE_1_SIGNOFF_AND_ARCHIVE_REPORT.md` 查询。

## 工具、锁定与本地核查

- 验收环境：Windows 11 Pro x64 build 26200，Node 24.22.3、npm 11.19.1、CPython 3.12.16、uv 0.13.9、Rust/Cargo 1.100.0（x64 MSVC）、MSVC v143 14.44.35207、Windows SDK 10.0.26100.0、WebView2 157.0.4341.60。此处记录的是验收时的版本，不是重新安装或测试的结果。
- 新增直接依赖：SQLAlchemy 2.1.9、Alembic 1.20.1、openapi-typescript 7.13.0、Tauri CLI 2.12.6、Tauri 2.12.7、tauri-build 2.7.6。锁定入口：[Python 清单](../../apps/backend/pyproject.toml)与[锁](../../apps/backend/pylock.toml)、[npm 清单](../../apps/desktop/package.json)与[锁](../../apps/desktop/package-lock.json)、[Cargo 清单](../../apps/desktop/src-tauri/Cargo.toml)与[锁](../../apps/desktop/src-tauri/Cargo.lock)。归档前六个文件对工程基线的 `git diff --exit-code` 为 0；本轮不重锁、不重装依赖、不重复应用验收。
- 归档前 `develop`、HEAD 与验收基线一致，暂存区为空，唯一非忽略修改是兼容矩阵。矩阵 SHA-256 `52755B02FDA6F50F26D8518E2A545BF7EBB2A2DE63DD561ED709BF0A11360F97`，未编辑、未暂存、未提交。
- 忽略的项目缓存、虚拟环境、依赖、构建输出及本地 WebView 证据保持原位。归档时确认最终验收报告引用的本地 `summary.json` 和截图仍在；原始执行记录与首次失败保留在原报告。未发现新增非忽略运行产物。验收端口 1420、18000、19222 无监听；原有 8000（PID 4）未触碰。

## GitHub 远程备份：阻塞

`origin` 已配置为 `https://github.com/YH0328H/NovelOS.git`，无需重复配置。Git Credential Manager 2.9.1 可用。无交互 `git ls-remote --symref origin` 首次退出 128（连接重置），保留 TLS 验证并以 HTTP/1.1 重试退出 128（`Repository not found`）；匿名 GitHub 仓库 API 返回 HTTP 404。上述结果不能证明仓库不存在或为空，也不能证实当前 Git 身份有访问权限。本轮未进行 fetch 或 push；远端私有属性、默认分支、refs、共同祖先、独有提交和远端 `develop` SHA 均未知。未收集或记录认证凭据。

1. 作者在 GitHub 网页以有权限的账号确认 `YH0328H/NovelOS` 的准确路径、私有属性及写入权限，并在本机通过 Git Credential Manager 的官方浏览器流程完成登录或组织授权。不要在聊天中提供令牌。若仓库地址不同，先确认新地址，不沿用未经核实的目标。
2. 认证后重试 `git ls-remote --symref origin`，核对默认分支和全部 refs；只有成功且没有 refs 的响应才可作为空库依据。有历史则用只读 fetch 获取相关分支，核对共同祖先、远端独有提交及目标 `develop` 的可快进性。无共同祖先、存在未整合的远端独有历史、默认分支有未知历史或权限不足时，停止发布并交由作者决定如何整合。
3. 发布前复核归档后的 `develop` 树及可达历史不含敏感文件。路径初筛只出现已跟踪的无凭据 `.env.example`；它仍命中字面的 `.env*` 禁推边界。若该边界也包括公开模板，作者需先明确确认处理方式：从当前树删除不能从既有历史中移除它，本次不改写历史，也不自行例外放行。
4. 仅在上述门槛满足后，以 `git push origin refs/heads/develop:refs/heads/develop` 发布，不强推、不发布 `main` 或标签。用 `git ls-remote --exit-code origin refs/heads/develop` 与 `git rev-parse develop` 比对完整 SHA，记录实际结果后才将备份标记为通过。

## 未完成与下一阶段

初次归档时，GitHub 备份尚未完成；后续结果见下节。完整依赖漏洞审计、生产安装包与发布版 API 联通仍未验收，不影响已签收的本地开发模式范围。Phase 2 的规划入口为[任务书 §7](../specifications/06_NOVELOS_AI_CODING_AGENT_DEVELOPMENT_TASKBOOK_V1.md#7-phase-2project-domain)及[审批顺序 ADR](../architecture/decisions/ADR-001-APPROVAL-AND-COMMIT-ORDER.md)。须等作者明确授权后才启动；本次没有实施任何 Phase 2 功能。

## GitHub 远程备份复验（2026-11-19）

- 本机未找到 `gh`；Git Credential Manager 官方浏览器授权退出 `0`。原登记账号 `ChareYH` 查询返回 `Repository not found`（`128`）。浏览器授权后新增账号 `YH0328H`，首次查询因连接失败退出 `128`，重试成功。已授权 Git 访问而匿名仓库元数据查询返回 HTTP `404`，与作者指定的私有仓库一致；未单独读取 GitHub 仓库可见性元数据。写入权限由 `git push --dry-run`（`0`）及实际成功推送验证。未输出认证凭据。
- `git ls-remote --symref origin` 在推送前两次返回 `0` 且无引用，第二次紧邻实际推送。远端没有可见默认分支、`develop`、`main` 或其他引用；无远端可达提交可供比较，因此共同祖先、远端独有提交与分歧不适用。没有 fetch、合并或改写历史。
- 对将要发布的 `develop` 可达历史核对受保护路径及三个 `apps/backend/.env.example` 文件版本。模板仅含本机示例、注释和占位值，未见真实凭据，满足作者批准的例外。未发现真实 `.env`、缓存、数据库或其他受保护路径；常见凭据特征筛查无命中，不等同于完整安全审计。
- `git push --no-follow-tags --porcelain origin refs/heads/develop:refs/heads/develop` 退出 `0`，仅创建 `develop`，未强推、未推 `main` 或标签。目标：`https://github.com/YH0328H/NovelOS.git`。
- 推送后 `git ls-remote --symref origin` 退出 `0`。`HEAD` 指向 `refs/heads/develop`，它是唯一返回的远端分支。远端与本地 `develop` 的完整 SHA 均为 `e9309bec96c0217c4b65e83a386ed5eff84caf25`。本地 `main` 仍为 `009f910b8e6ee62adefe3a6aa18b4be50d100f74`。
- 本节为推送后本地记录，未暂存、未提交；不改变已验证的备份提交。原兼容矩阵继续保留，未暂存。Phase 2 未启动。
