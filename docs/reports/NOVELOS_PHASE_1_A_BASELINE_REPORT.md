# Phase 1-A：基线与远程核对

2026-11-19。Phase 0 成果 `806b035`、签收证据 `79acac7`、项目协作规则 `f82e40a` 分别按 8/2/3 文件提交；逐次暂存检查及 `git diff --check develop..HEAD` 退出 0。`develop` 快进至 `f82e40a` 后建立 `feature/phase1-foundation`；`main` 仍为 `009f910`。兼容矩阵未暂存、未改内容。

复用 Node 24.22.3 / npm 11.19.1、CPython 3.12.16、uv 0.13.9，无基线依赖变更。前端 `npm run lint`、`format:check`、`type-check`、`test`、`build` 均退出 0（1 项测试）；后端 `uv pip check`、`compileall`、Ruff lint/format、mypy、pytest 均退出 0（9 项测试，既有 TestClient 弃用提示）。本机 `node .cache/novelos-0f-smoke.cjs` 使用 API 18000、Vite 1420，退出 0；实际 Chrome CORS 正反例、404 关联和进程清理通过。8000 原监听不动。

`origin` 配置为作者批准的私有 GitHub 仓库。`git ls-remote --symref` 无交互查询退出 128；无法核实授权身份、远端 refs 或其历史。未推送、未抓取、未覆盖远程历史。远程备份阻塞不影响本地 1-B。
