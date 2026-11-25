# NovelOS Phase 1 final acceptance

2026-11-19, Windows 11 Pro x64 build 26200. **Local Phase 1 engineering acceptance passed. GitHub publication is blocked; author acceptance is pending.** Phase 0 was previously accepted by the author. No Phase 2 work was started.

| Stage | Result | Evidence |
| --- | --- | --- |
| 1-A | PASS locally; BLOCKED remotely | `806b035`, `79acac7`, `f82e40a` established the three Phase 0 baseline commits; `524400a` records checks. Phase 0 regression passed. `origin` configured; no push. |
| 1-B | PASS | `568657b`: factory, lifespan, local CORS, canonical/legacy health and structured request correlation. |
| 1-C | PASS | `5b1a1f8`: SQLite foreign keys, connection disposal, explicit isolated Alembic migration; no business tables. |
| 1-D | PASS | `325879b`: repeatable OpenAPI and TypeScript output, automated drift detection and runtime contract test. |
| 1-E | PASS | Windows native locked build and real Tauri window; dedicated 1-E report lists toolchain and first failures. |
| 1-F | PASS | Real WebView2, runtime online/offline, 2D keyboard navigation, CORS and server correlation, temporary database and process cleanup. |

## Runtime evidence

`cargo build --locked --manifest-path apps/desktop/src-tauri/Cargo.toml` (0) built the debug Windows application. The local Node harness launched that executable with an isolated WebView2 profile and process-only loopback DevTools. It used separate Vite and FastAPI processes; no Chrome substitute. The second run exited 0; local evidence is in `.cache/phase1-webview-8c82bef0-210c-48e1-8d16-c05d4f35ff12/` (`summary.json`, screenshot, WebView event and service logs). The first harness run exited 1 because React development mode aborted the first parallel health request and the harness selected it rather than the completed request. The harness was corrected to select the actual HTTP 200 or refused request.

| Gate | Result |
| --- | --- |
| Launch and render | PASS: actual Windows Tauri WebView loaded `http://127.0.0.1:1420`; heading and health status rendered. |
| Canonical health and CORS | PASS: WebView sent `Origin: http://127.0.0.1:1420` to `127.0.0.1:18000/api/v1/health`; HTTP 200 and matching `Access-Control-Allow-Origin`; connected UI. |
| Server correlation | PASS: response `X-Correlation-ID` `ce36fa62b68f41888b420bf786c8b90d` matched the server JSON request log. |
| Offline | PASS: backend stopped, window reopened; expected `ERR_CONNECTION_REFUSED`, UI displayed `API 未联通`. |
| Keyboard | PASS: Tab, Tab, Enter activated `#/projects`; route heading, keyboard focus and `aria-current` matched. |
| Console | PASS: no errors online; only the expected connection-refused resource error offline. |
| Database and migration | PASS: ordinary startup did not create the isolated database. Explicit `python -m alembic -x db=<isolated SQLite URL>` ran `upgrade head`, repeat `upgrade head`, `downgrade base`, `upgrade head` (0 each); backend tests independently assert revision, empty domain schema, connection release and invalid URL rejection. No author database was migrated. |
| Cleanup | PASS: both native windows closed with exit 0; Vite, FastAPI and the temporary WebView debugger listeners released ports 1420, 18000 and 19222. Pre-existing port 8000 PID 4 was left alone. |

## Regression and tools

- Frontend lint, formatting, type check, 2 tests, contract drift check and Vite production bundle: exit 0 each. Backend `uv pip check` (39 compatible packages), Ruff lint and format, mypy and `pytest --basetemp <isolated .cache path>` (16 passed): exit 0 each. Existing Starlette/httpx warning is non-blocking. No unrelated npm package versions changed. The development runtime is the Phase 1 release gate; installer, Python packaging/management and production connectivity were not tested or promised.
- Node 24.22.3, npm 11.19.1, Python 3.12.16, uv 0.13.9, Rust/Cargo 1.100.0 x64 MSVC, MSVC v143 14.44.35207, SDK 10.0.26100.0, WebView2 157.0.4341.60. Added direct packages: SQLAlchemy 2.1.9, Alembic 1.20.1, openapi-typescript 7.13.0, Tauri CLI 2.12.6, Tauri 2.12.7 and tauri-build 2.7.6. Python transitive additions: Mako 1.4.3 and MarkupSafe 3.0.4. Direct package licenses were checked against installed metadata; a complete vulnerability inventory/registry audit is not claimed.

## Git and next gate

- `main` remains `009f910`. The Phase 0 fix branch remains at `f82e40a`. Phase 1 local integration target is `develop`, using only a fast-forward from `feature/phase1-foundation` after tests. This report is part of the acceptance commit.
- The dependency compatibility matrix remains outside all commits with its original unstaged SHA-256 `52755B02FDA6F50F26D8518E2A545BF7EBB2A2DE63DD561ED709BF0A11360F97`. Cache, toolchain, local settings, test data and runtime evidence were not staged.
- Remote `https://github.com/YH0328H/NovelOS.git`: anonymous `ls-remote` exit 128 (authentication needed); noninteractive configured lookup exit 128 (`Repository not found`). The remote cannot be assumed empty. No fetch or push was performed. Use official GitHub authentication, verify refs and ancestry, then publish only authorized `develop` without forcing.
- Next: author reviews/signs off Phase 1 and separately authorizes Phase 2. Carry forward the app factory, explicit migrations, generated transport contracts and least-privilege shell to Project/Branch work. No new design ADR or scope expansion was needed.

## 作者正式签收（2026-11-19）

作者正式签收 Phase 1-A 至 1-F，确认本地工程及 Windows Tauri/WebView2 桌面集成验收通过。签收对应的 `develop` 工程基线为 `6bc0206ecd1e9f66028914a688dc5bfc09ac8559`。验收证据包括前端 2 项、后端 16 项测试及隔离数据库迁移、API 契约与类型漂移校验。`main` 未改变，原有兼容矩阵工作区修改继续保留。

本签收更新上文的历史待签收状态，不改动原始验收记录，不涵盖 GitHub 发布、生产安装包、发布版 API 联通或完整依赖漏洞审计。远端备份尚未完成。Phase 2 未获授权。详见[签收与归档索引](NOVELOS_PHASE_1_SIGNOFF_AND_ARCHIVE_REPORT.md)。
