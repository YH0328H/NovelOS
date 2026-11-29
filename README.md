# NovelOS（墨枢）

面向长篇小说创作的 AI 原生本地桌面创作工作台。坚持**本地优先、单用户优先、模块化单体**，以及作者对正式正史（Canon）与受保护记忆的最终决定权。

**当前基线：`v2.0.0` + 总导演主控首屏（开发分支向 `v2.1.0` 演进）**

- **打开即总导演主控对话框**：自然语言聊构思，一键派发给 5 位专家 Agent（世界设定官 / 人物导演 / 剧情策划 / 记忆管理员 / 执笔写手）自动填写世界书、人物关系图谱、多线泳道时间轴、核心记忆与章节草稿，零前置手填。
- **多渠道模型中心 & 分厂商 Prompt Caching 模板**：内置 13 家服务商预设、4 种协议（OpenAI Compatible / Anthropic / Gemini / Ollama）、一键拉模、8 套官方缓存读写模板与 6 角色路由。
- **三套全维度整合美学主题**：`origami-metal`（折光·结构感）、`neon-flow`（流光·未来感）、`editorial-cinema`（细腻·电影感），搭配非阻塞 Toast 与二次确认浮层。
- **百万字记忆与创作生态**：SillyTavern 式 3 层递归 Lorebook、Graphiti-lite 双时序图谱 + HippoRAG 多跳召回、免依赖 TXT/MD/DOCX 文档 RAG、Plottr 式多线泳道 + `[[ ]]` 双链反链、本地 Markdown 目录 Cowork 同步、`stdio`/HTTP MCP 工具、`SKILL.md` 技能生态、CodeMirror 6（中文 IME 保护）与 TXT/DOCX/EPUB3 导出。

## 文档入口

- [文档总索引](docs/README.md) · [核心规范与当前任务书](docs/specifications/README.md)
- [统一视觉与交互设计规范（V2.1）](docs/design/NOVELOS_DESIGN_SYSTEM_AND_UX_SPEC.md)
- [Windows 安装、开发与离线打包指南](docs/development/SETUP_WINDOWS.md) · [工程开发与测试规范](docs/development/ENGINEERING_STANDARDS.md) · [AGENTS.md](AGENTS.md)

## 目录结构

- `apps/desktop`：React 19 + TypeScript + Vite（`React.lazy` 拆包）+ Tauri 2 桌面前端
- `apps/backend`：Python 3.12+ / FastAPI / SQLAlchemy 2 / Alembic（`0030` 迁移头）/ SQLite + FTS5 本地后端与私有桌面管道
- `packages/shared-types`：跨应用传输契约（OpenAPI 与桌面 RPC 类型）
- `docs`：精简后的核心规范、ADR、统一设计规范与工程指南
