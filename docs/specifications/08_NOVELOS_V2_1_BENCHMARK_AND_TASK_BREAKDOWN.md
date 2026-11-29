# NovelOS v2.1 / v2.2 全量整合调研报告与详细任务拆分书

> 本规范整合云盘《墨枢全量调研报告》（19 个项目）与独立全网调研（补齐 Sudowrite、Lex AI、Cursor、Mem0、中文网文平台与开源 AI 小说生成器等 10 个关键标杆），对齐当前 `v2.0.0` + 总导演主控代码基线，拆分出 M1–M3 共 18 个原子工程任务。

## 1. 调研纠偏与收敛结论

1. **交互范式**：主对话框采用 Cline/Codex/天枢范式（打开即总导演对话、Plan/Act 开关、内嵌绿增红删 Diff、交付门 GREEN/YELLOW/RED、真流式吐字），正文编辑器采用 Cursor/Sudowrite/番茄/橙瓜心流范式（防抖自动保存黄/绿灯、`Tab` 幽灵续写、`Ctrl+K` 局部五感润色与去 AI 味、会话字数目标）。
2. **记忆架构**：放弃重型 LightRAG 全文 LLM 建图，坚持 **SQLite Canon（唯一事实源）+ Graphiti-lite 双时序边 + SillyTavern 递归世界书 + Mem0 式章后轻量异步提炼（标 `INFERRED` 不碰 Canon）+ 大窗口官方 Prefix Caching**。
3. **零手填原则**：由总导演主控对话自动派单给 5 位专家填好全工作区数据，传统表单页退居查看与微调抽屉；侧栏 19 入口收束为 5 大一级工作区并保留全部深链兼容。
4. **不可绕过红线**：Draft / Proposal / Canon / Memory 严格分离；`Approved != Applied`；`INFERRED` 不自动升格为 `EXPLICIT`；创意顾问输出隔离；零新增重型依赖，保持 100% 离线 Windows 打包兼容。

## 2. 里程碑与 18 个原子任务总表

### M1（v2.1.0）：真流式主控、Plan/Act 内嵌 Diff 与写作防丢稿地基
- **T1.1** 后端流式事件发射器：`model_channels.py` `chat_stream()` + `desktop_identity.py` 输出 `{"stream": true}` 帧（兼容 OpenAI/Anthropic/Gemini/Ollama）。
- **T1.2** 前端 `novelos://stream` 实时订阅：打字机逐字吐字 + OpenCode 式单行折叠思考/专家进度条（`workspace-api.ts`、`DirectorHomeChat.tsx`、`AgentChatWorkbench.tsx`）。
- **T1.3** 主对话框 `Plan / Act` 显式开关 + 内嵌绿增红删 Diff 审批卡（`Shift+Tab` 切换，Plan 模式只读禁写入）。
- **T1.4** 天枢式 `TaskContract` 与交付门（`GREEN` / `YELLOW` / `RED` 证据检查，`RED` 拦截一键入库）。
- **T1.5** 写作台防抖自动保存（2.5s 防抖 + 黄/绿状态灯 + IME 保护）+ 会话净增字数与每日目标进度条（`ChapterWriter.tsx`、`GoalBar.tsx`）。
- **T1.6** 检查点三档回滚：仅回滚正文 / 仅重置对话 / 正文与对话联动回滚（`RewindOverlay.tsx`）。

### M2（v2.1.1）：心流写作手感与「章后防吃书」自动闭环
- **T2.1** CM6 `Tab` 幽灵续写扩展（`ghost-text-extension.ts` + `writer.ghostComplete`，严格兼容中文 IME）。
- **T2.2** `Ctrl+K` 悬停局部改写 + 本地中文网文去 AI 味/套话实时体检（`InlineRewriteBar.tsx`、`narrative-diagnostics.ts`）。
- **T2.3** Mem0 + Letta 式章后轻量「防吃书」整理引擎（`memgraph.digestChapter`：单次提炼人物状态变化与伏笔，旧边失效保留历史，全部标 `provisional`）。
- **T2.4** 强制待办伏笔回收看板（超 10 章未回收提醒 + 一键带入总导演下一章指令）。
- **T2.5** NovelCrafter 式 Codex 章节演变（Progressions）与 `Exclude from AI` 排除开关。
- **T2.6** 对话流分支探索（`chat.threadFork` + `Create Branch` 按钮，探索 A/B 剧情线不污染主线程）。

### M3（v2.2.0）：极简收束、清零遗留弹窗与生态完善
- **T3.1** 侧边栏 19 入口收束为 5 大一级工作区（总导演对话 / 写作台 / 故事与泳道 / 记忆与工具 / 设置），保持所有旧 Hash 深链兼容。
- **T3.2** 全量清零旧页面残留的 40 处 `window.confirm`（替换为 `ConfirmButton` / `ToastProvider`）。
- **T3.3** 全量重构旧页面残留的 20 处原生 `<fieldset>` 为统一主题 Token 卡片。
- **T3.4** 批处理工作流并发槽升级（`workflows.py` `RLock()` → `BoundedSemaphore(3)`）。
- **T3.5** Composer `+` 知识库/`SKILL.md` 快捷挂载栏 + MCP 工具描述防投毒隔离。
- **T3.6** 全量门禁回归、版本号同步、`contracts:generate` 与 Windows 离线安装包生命周期验收。
