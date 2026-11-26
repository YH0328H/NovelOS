# NovelOS

面向长篇小说创作的 AI 原生本地桌面创作工作台。以作者为中心、作品为载体、知识为基础、智能为驱动、创作为核心，坚持本地优先、单用户优先与作者对正式设定和内容的最终决定权。

**当前基线：V1.0（`v1.0.0`）**——已完成 Tauri 2 桌面壳、19 页深空毛玻璃工作台与三层轨道力导向神经图、多作品/分支隔离、Creative Engine、8 类故事实体与研究证据库、CIE 四层上下文与视角隔离、Model Gateway（远程 + Ollama）、多专家 Agent 与工作流、Proposal 审批与 Project State Manager 正式提交、预算与 Command Center、本地分块备份恢复。

## 文档入口

- [文档总索引](docs/README.md) · [核心规范索引](docs/specifications/README.md) · [统一视觉与交互设计规范](docs/design/NOVELOS_DESIGN_SYSTEM_AND_UX_SPEC.md)
- [Windows 安装与启动指南](docs/development/SETUP_WINDOWS.md) · [工程开发与测试规范](docs/development/ENGINEERING_STANDARDS.md) · [AGENTS.md](AGENTS.md)

## 目录结构

- `apps/desktop`：React 19 + TypeScript + Vite + Tauri 2 桌面前端
- `apps/backend`：Python 3.12+ / FastAPI / SQLAlchemy 2 / Alembic / SQLite + FTS5 本地后端与私有桌面管道
- `packages/shared-types`：跨应用传输契约（OpenAPI 与桌面 RPC 类型）
- `docs`：核心规范、ADR、统一设计规范与工程指南
