# NovelOS Batch 7 总验收报告：全功能端到端实测与集中修 Bug

- **报告日期**：2026-11-25
- **仓库分支**：`codex/phase2-project-foundation`（基线提交 `87ac202`）
- **规范依据**：`04 完整系统设计` → `05 核心子系统详设` → `01 工程实施总方案` → `06 开发任务书` → `ADR-001 / ADR-002 / ADR-003`
- **实测模型**：远程 Chat Completions 兼容端点（`deepseek-v3.2`，非思考模式，`tokenLimitField=max_tokens`，`jsonMode=true`，凭据仅加密保存在隔离测试档案，未写入仓库/日志）
- **隔离测试档案**：`.cache/p2-identity-20261125-0000-4000-8000-000000000007`（完全隔离，未污染真实数据或历史测试档案）

---

## 一、实测范围与逐项结果（「时锁城」全链路）

| 实测项 | 验证内容 | 实测结果 | 关键证据 |
|---|---|---|---|
| **0. 模型接入与探活** | `model.set`（`remember=true`）+ `model.test` + 会话重启后 `model.activate` | **通过** | DPAPI 加密落盘与重激活正常；`deepseek-v3.2` 探活耗时 `1.25s` |
| **1. Creative Engine** | 模糊创意输入 → 意图分类（`EXPLICIT / CONSTRAINT / INFERRED / OPEN`）→ 方向提案（`PARKED` / `REJECTED` / 选定确认）→ Blueprint `CONFIRMED` | **通过（修 Bug 后）** | 生成 5 条意图与 4 个不同方向；`CONFIRMED` 后 `canon.coreRead` 为 `null`，未泄露入 Canon |
| **2. 设定实体与审批治理（ADR-001）** | 世界实体「时锁城」、人物「林暮声」「苏未央」、故事线「午夜时锚危机」经审批中心走 `Draft → Submitted → Reviewing → Approved → Applied` | **通过** | 负例 1：`Draft` 状态直接 `proposal.apply` 返回 `CONFLICT`；负例 2：`Approved` 后 `canon.entityHistory` 仍为空（`Approved ≠ Applied`）；`Apply` 后全部落为正式版本 `v1` |
| **3. 研究笔记与知识包** | 录入 2 篇样稿研究笔记 → `Provisional → Verified`（92% / 88%）→ 创建并挂载知识包 → 检索验证 | **通过** | `research.search` 命中 2 条；`research.topicSearch` 挂载知识包且 `verifiedOnly=true` 命中 2 条 |
| **4. 三栏写作工作台、CIE 与版本历史** | 创建第 1/2 章 → CIE 上下文编译 → Writer 真模型生成草稿 → 带溯源（`writerJobId`）保存 `v1` → 覆盖编辑保存样稿 `v2` → 版本历史查询 | **通过** | CIE 对含 `viewpoint` 章节严格执行视角知识隔离；Writer 生成草稿并记录 `provenance`；`story.manuscriptHistory` 完整保留 `v1/v2` |
| **5. 连续性审阅与修改闭环** | 第 1 章（对照，预期 0 冲突）与第 2 章（目标，预期检出预设 2 处 `canon_conflict`）→ 修复两处冲突保存后一键重审 | **通过** | 第 1 章 `0` 冲突；第 2 章精准命中「二十六岁 vs 34 岁」及「左眼角月牙形银色胎记 vs 苏未央左手小指/林暮声右眼角」全部预设冲突（3 条精确引文）；修复重审后降为 `0` 冲突 |
| **6. Specialist / Advisor 隔离 / 工作流 / 预算 / Command Center** | Specialist（`world` + 知识包）、Creative Advisor 私有咨询、工作流 `Running → Paused → Running → Cancelled`、全局/作品预算与 Command Center 指标、跨作品隔离负例 | **通过** | Advisor 私有输出未出现在 `runtime.previewHistory` 或 `story.chapterContext`；工作流暂停/恢复/取消状态机一致；全局/作品每日 Token 记账精确（`12,944` Token，7 次真实模型调用）；跨作品读取 `story.read` / `canon.entityRead` 均被拒绝（`NOT_FOUND`） |
| **7. 批量存稿拆章导入、整书导出与 Spatial Home** | 在独立分支验证长篇多章批量导入拆章（仅草稿，不自动入 Canon）、整书合集导出数据源校验（2 章正文 + 4 实体正史 + 2 篇已核验研究，无 Advisor 泄露）、Spatial Home 五域五视角与 2D 等价视图 | **通过** | 批量导入 3 章均为普通草稿（`canon.entityHistory` 为空）；前端 19 项单测（含 `splitManuscriptChapters`、`diffLines`、`locateQuoteRange`、`summarizeContextManifest`、`detectSpatialFallback`、`SPATIAL_VIEWPOINTS`）全部通过 |

---

## 二、实测暴露的 Bug 与修复记录

### Bug #1：`CreativeSuggestions.analyze` 在真实模型调用下间歇性误报 `MODEL_EVIDENCE_MISMATCH`
- **现象**：调用 `blueprint.previewStart(kind="intents")` 使用 `deepseek-v3.2` 时，模型返回的 `source_text` 确为作者原文精确子串（如 `"我想写一部都市科幻悬疑长篇《时锁城》"`），但将 `EXPLICIT` 项的 `content` 精简为子句 `"写一部都市科幻悬疑长篇《时锁城》"`，触发领域层 `IntentInput.__post_init__` 校验（`EXPLICIT` / `CONSTRAINT` 要求 `content == source_text`）并抛出 `MODEL_EVIDENCE_MISMATCH`。
- **根因**：
  1. `apps/backend/novelos_api/creative_suggestions.py` 的 `analyze()` 提示词未明确要求 `EXPLICIT` 与 `CONSTRAINT` 项的 `content` 必须与 `source_text` 完全一致，`propose()` 未明确要求 `intent_indices` 去重；
  2. 服务层未对「`source_text` 是作者原文子串且 `content` 是 `source_text` 的精确原样子串」这一无改写情形做严格对齐。
- **修复文件**：
  - [creative_suggestions.py](file:///d:/AIWorks/GPT/NovelOS/novelos-starter-v0.1/novelos-starter/apps/backend/novelos_api/creative_suggestions.py)：
    - 在 `analyze()` 与 `propose()` 提示词中明确逐字一致性与去重约束；
    - 仅当 `item.classification in (EXPLICIT, CONSTRAINT)` 且 `item.source_text in blueprint.source_text` 且 `item.content` 为 `item.source_text` 的非空精确子串时，将 `source_text` 对齐为 `item.content`（零编造、不放宽领域层校验；任何改写/杜撰仍严格报 `MODEL_EVIDENCE_MISMATCH`）；
    - 在 `propose()` 中使用 `dict.fromkeys(item.intent_indices)` 保序去重（越界索引仍严格拒绝）。
  - [test_model_gateway.py](file:///d:/AIWorks/GPT/NovelOS/novelos-starter-v0.1/novelos-starter/apps/backend/tests/test_model_gateway.py)：新增回归测试 `test_creative_suggestions_verbatim_subclause_and_dedup`（覆盖精确子句正向用例、索引去重正向用例、以及改写 `EXPLICIT` 仍拒绝为 `MODEL_EVIDENCE_MISMATCH` 的负例）。

### 环境构建项：Tauri 二进制前端资源同步
- **发现**：`apps/desktop/src-tauri/target/debug/novelos-desktop.exe` 编译时间早于 Batch 1–6 前端构建产物。
- **处理**：使用仓库便携工具链执行 `cargo build --features custom-protocol` 完成重编，确保 `novelos-desktop.exe` 内嵌最新 Batch 1–6 前端资产。

---

## 三、全量质量门禁实测命令与退出码

| 检查项 | 执行命令（摘要） | 退出码 | 结果 |
|---|---|---|---|
| 后端单测（含新增回归测试） | `apps/backend/.venv/Scripts/pytest.exe --basetemp=.pytest_cache/tmp`（工作目录 `apps/backend`） | `0` | **105 passed**, 1 warning |
| 后端 Lint | `apps/backend/.venv/Scripts/ruff.exe check novelos_api tests` | `0` | All checks passed |
| 后端类型检查 | `apps/backend/.venv/Scripts/mypy.exe novelos_api` | `0` | Success: no issues found in 60 source files |
| 前端类型检查 | `npm run type-check`（`apps/desktop`） | `0` | 通过 |
| 前端 Lint | `npm run lint`（`apps/desktop`） | `0` | 通过 |
| 前端生产构建与品牌资产检查 | `npm run build`（`apps/desktop`） | `0` | `dist/` 构建成功 |
| 前端单测 | `npm test`（`apps/desktop`） | `0` | **19 passed**, 0 failed |
| 共享契约同步校验 | `npm run contracts:check`（`apps/desktop`） | `0` | 通过 |
| Tauri 桌面端构建 | `cargo build --features custom-protocol`（`apps/desktop/src-tauri`） | `0` | `novelos-desktop.exe` 构建完成 |
| Tauri Rust 单测 | `cargo test`（`apps/desktop/src-tauri`） | `0` | **1 passed**, 0 failed |
| 凭据防泄露扫描 | 扫描 `apps/` 与 `docs/reports/` 确认无本次测试 Key | `0` | 0 命中 |

---

## 四、桌面端手工交互复核入口（已预置「时锁城」完整数据）

隔离档案 `.cache/p2-identity-20261125-0000-4000-8000-000000000007` 已保留完整「时锁城」作品、已提交正史、2 篇已核验研究笔记与知识包、第 1/2 章草稿（第 2 章已恢复为含 2 处预设冲突的版本方便直接点击定位高亮）以及已加密保存的测试模型配置。可在本地直接运行以下命令拉起桌面端进行目视复核：

```powershell
apps\desktop\src-tauri\target\debug\novelos-desktop.exe --synthetic-identity 20261125-0000-4000-8000-000000000007
```

---

## 五、已知限制与待定项

1. **桌面 GUI 视觉与键盘实操**：后端 IPC 全链路、前端单测/构建及 Tauri 二进制均已实测通过；WebView2 真实窗口下的 DPI 100%/150% 视觉走查与手工点按交互建议通过上方命令由作者目视终验。
2. **ADR-003 3D 渲染库原型验收**：当前 Spatial Home 采用稳健的 CSS/DOM 空间映射与完整 2D 等价视图（含 WebGL / 低性能 / 减弱动态回退检测），未引入未批准的 Three.js / R3F 依赖，符合 ADR-003 决策边界。
3. **测试凭据清理**：本次实测使用的临时 Key 仅存于隔离目录 `.cache/p2-identity-20261125-0000-4000-8000-000000000007/desktop-identity.sqlite3`（已被 `.gitignore` 忽略），验收完毕后可在设置页点击「忘记已保存凭据」或删除该隔离目录。
