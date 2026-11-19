# NovelOS

面向长篇小说创作的 AI 原生创作生态。以作者为中心、作品为载体、知识为基础、智能为驱动、创作为核心，保留作者对正式设定和内容的最终决定权。

**当前：Phase 0 启动准备，未通过最终验收。** 前端为 React Starter，后端为 FastAPI Starter。空间首页、数据库和桌面壳还没有实现，不要把静态首页文本当成后端运行状态。

## 从这里开始

- [Windows 安装与启动指南](docs/development/SETUP_WINDOWS.md)、[开发和测试规范](docs/development/ENGINEERING_STANDARDS.md)
- [工程准备验收报告](docs/reports/NOVELOS_PHASE_0_FINAL_READINESS_REPORT.md)、[文档总索引](docs/README.md)、[AGENTS.md](AGENTS.md)

主要技术基线：Windows 优先；Tauri 2 + React + TypeScript + Vite；npm 与 `package-lock.json`；Python 3.12+、uv、FastAPI、Pydantic v2；SQLite + FTS5、SQLAlchemy 2、Alembic 在 Phase 1 集成；REST/OpenAPI，长任务后续再接 SSE。Spatial Neural Interface 是首页入口，编辑、研究、审批等专业工作区仍独立可达。

`apps/desktop` 为前端，`apps/backend` 为本地 API，`packages/shared-types` 预留跨应用契约。作品访问由后端校验 `project_id`；Agent 不写 Canon，正式写入经 Project State Manager，模型接入走 Model Gateway。设计变更依规范和已批准 ADR。
