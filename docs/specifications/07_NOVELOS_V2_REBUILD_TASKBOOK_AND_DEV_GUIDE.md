# NovelOS v2.0 重构开发任务书与开发过程参考

> **基线版本**：`v1.1.0`（`main` `64b3dc6` / `develop` `b18c58b`）  
> **架构红线**：严格保持 NovelOS **本地优先、单用户优先、模块化单体、Draft/Proposal/Canon 作者审批边界、SHA-256 后端防篡改打包**五大护城河不变。

---

## 1. 重构目标与四期路线图

| 阶段 | 目标版本 | 核心交付 |
| :--- | :--- | :--- |
| **Phase A** | `v1.2` | **止血与底座重塑**：修复 `identity.rs` 17 错误码误杀会话与 15 分钟死锁 + 30s 冷启动超时 + 流式 IPC 事件通道；重构多渠道多协议模型中心（预设模板、自动拉取 `/v1/models`、改模型不重填 Key、局域网 HTTP 开关、分厂商 Prompt Caching 读写模板、按角色路由与重启自动恢复）；三栏工作台、去原生 `window.confirm` 与裸 `<fieldset>`、Toast/Undo、防抖自动保存；整合「折光·结构感 / 流光·未来感 / 细腻·电影感」三套全维度主题。 |
| **Phase B** | `v1.3` | **AI 原生多 Agent 并行工作台 + 长对话动态压缩**：`0028` 迁移（多轮对话与压缩检查点）；Prefix Cache 保护的三级动态压缩引擎（MicroCompact / 水位线摘要换出 / `/compact` 检查点）；多线程并发 Agent 槽；内置 Agent 卡片墙与可视化权限矩阵；右侧 Artifacts 画布（行内批注 + Diff 采纳 + Proceed）；对话内嵌四态 HITL 审批卡（Approve / Edit / Reject / Respond）。 |
| **Phase C** | `v1.4` | **百万字融合记忆、递归 Lorebook、文档 RAG 与完整 MCP**：`0029` 迁移；Letta 三层记忆 + Graphiti 时序知识图谱（`[valid_from_ch, valid_to_ch]`）+ A-MEM 原子卡片 + HippoRAG 多跳检索；SillyTavern 风格递归动态世界书；拖入式 PDF/DOCX/MD/TXT 向量 RAG + 原文高亮溯源；完整 `stdio`/SSE/HTTP MCP 接入 Agent 自主调用；写作台选中浮窗流式改写。 |
| **Phase D** | `v1.5` | **高级创作生态**：本地目录直连协作（Cowork）；块级双链（`[[ ]]` / `(( ))`）与反链；Plottr 式多线剧情泳道与文档/白板双引擎；灵感墙（Braindump）；Worktree 隔离分支并行探索；标准化 `SKILL.md` 与后台事件自动化（Automations）；路由懒加载拆包（<500 kB）。 |

---

## 2. Phase A 详细任务清单（v1.2）

### A1. Rust 宿主会话防撕裂与流式 IPC 通道
- `apps/desktop/src-tauri/src/identity.rs`：
  - 补全 `Host::workspace` 全部 28 个后端合法业务错误码透传；
  - 仅在真正未知/会话拒绝时清除凭据，并尽力同步 `logout` 或重置管道，根除前后端会话撕裂死锁；
  - `Pipe::call` 对 `op == "begin"` 放宽至 30 秒超时，`model.fetchModels` / `model.test` 75 秒；
  - 后台读线程支持识别 `{"stream": true, ...}` 事件帧并通过 `app.emit("novelos://stream", payload)` 推送至 WebView。
- `apps/desktop/src/App.tsx`：Tauri 生产模式跳过无效 `http://127.0.0.1:8000/api/v1/health` 探测。

### A2. 多渠道多协议模型中心 + 分厂商 Prompt Caching 模板
- `apps/backend/novelos_api/model_channels.py` & `desktop_identity.py` & `remote_model.py`：
  - `desktop-identity.sqlite3` 新增 `model_channels` 与 `model_routing` 表，向后兼容旧 `remote_credential` 单行数据；
  - 内置主流厂商预设（DeepSeek、OpenAI、Anthropic、Gemini、OpenRouter、硅基流动、火山方舟、阿里云百炼、智谱 GLM、Moonshot、Ollama、LM Studio、自定义兼容渠道）；
  - API Key 本机 DPAPI 加密存储，修改渠道非密钥字段保留原密文不强制重填；重启后自动恢复启用；
  - 支持自动拉取 `/v1/models`（OpenAI / Anthropic / Gemini / Ollama）；
  - 支持分厂商官方 Prompt Caching 上下文模板：`auto` / `anthropic_ephemeral_5m` / `anthropic_ephemeral_1h` / `openai_prefix_key` / `deepseek_auto_kv` / `gemini_implicit` / `gemini_explicit_cache` / `none`，并归一化解析 `cached_read_tokens` / `cache_write_tokens` / `reasoning_tokens`；
  - 全协议流式生成（`stream: true`）与按角色路由（`chat` / `writer` / `reviewer` / `advisor` / `summarizer` / `embedding`）。
- `apps/desktop/src/ModelSettings.tsx`：重构为左右分栏多渠道模型中心，支持未保存直接测试连接、一键拉模弹窗、缓存模板选择与角色路由。

### A3. 三主题全维度美学系统与全局交互升级
- `apps/desktop/src/ui/theme.ts` / `ThemeStudio.tsx` / `styles.css`：整合落地三套全维度主题：
  1. `origami-metal`（折光 · 结构感：折纸工业美学、切面折光高光、强几何秩序、硬朗机械缓动）
  2. `neon-flow`（流光 · 未来感：深空暗底、3D 霓虹流光边框、60FPS 合成层粒子与科技 HUD、减弱动效降级保护）
  3. `editorial-cinema`（细腻 · 电影感：暖纸胶片色调、人文杂志排版、克制帧级微动效、长篇护眼）
- `apps/desktop/src/ui/ToastProvider.tsx` & `ConfirmPopover.tsx`：建立非阻塞 Toast（支持撤回）与定制确认浮层，替换全站原生 `window.confirm` 与裸 `<fieldset>`。
- `apps/desktop/src/workspace-navigation.ts` & `Workspace.tsx`：19 入口收束为 6 个清晰一级工作区，解除未选作品时设置/模型/Agent/知识库的空白门禁，写作台增加防抖自动保存。

---

## 3. 开发过程参考与交付纪律

1. **分支策略**：从 `develop` 建 `feature/v2-phase-*` 分支，小步提交；锁文件（`package-lock.json`、`Cargo.lock`、`pylock.toml`）与清单同提交，严禁手改完整性哈希。
2. **数据库迁移**：业务库变更统一走 Alembic 迁移（从 `0028` 起），升级前自动备份，零数据丢失。
3. **安全与审批红线**：API Key 仅本机加密，不进前端回显/日志/Git；受保护 Canon 与 Memory 写入只能经作者审批后由 `ProjectStateManager` 提交。
4. **验证门禁（每阶段必跑）**：
   - 前端：`contracts:generate` / `contracts:check` / `type-check` / `lint` / `format:check` / `test` / `build`
   - Rust：`cargo check --locked --offline` / `cargo test --locked --offline`
   - 后端：`ruff check .` / `mypy novelos_api` / `pytest -q` / `test-build-windows.py`
   - 打包与生命周期：`build-windows.py` + `windows-installer-lifecycle.mjs`
