# NovelOS 统一视觉设计系统与交互体验规范（V1.1 极简瑞士工业风）

> **状态**：权威统一设计规范（经作者拍板，V1.1 全面告别深空毛玻璃与多叠层后台，重构为 **NovelOS Cockpit 创作驾驶舱** + **Theme Studio 五套精调皮肤**，引入统一 Workspace Switcher、GoalBar 实时目标底栏、SideChat 全局私密旁路抽屉与 RewindOverlay 时间旅行浮层）。
> **技术栈**：Tauri 2 + WebView2（Windows 主平台），React 19 + Tailwind CSS v4 + Lucide 1.5px 线性图标 + SVG 测绘渲染层。
> **上级依据**：[完整系统设计](../specifications/04_NOVELOS_COMPLETE_SYSTEM_DESIGN_V1.md)、[ADR-001](../architecture/decisions/ADR-001-APPROVAL-AND-COMMIT-ORDER.md)、[ADR-002](../architecture/decisions/ADR-002-SPATIAL-NEURAL-INTERFACE.md)、[ADR-003](../architecture/decisions/ADR-003-FRONTEND-RENDERING-ARCHITECTURE.md)。

---

## 1. 不可突破的设计红线与美学原则

1. **本地优先、单用户优先**：面向长篇小说作者的精密桌面工作台，不引入云同步、多租户或社交噪音；不运行时联网下载字体或资产。
2. **极简瑞士工业美学（Zero Slop 原则）**：
   - **零廉价毛玻璃、零赛博霓虹、零径向装饰光晕**：全站禁用 `backdrop-filter` 堆叠与发光边框，依靠**纯净中性灰阶海拔**、`1px` 极细发丝分割线与精准 `4px / 8px` 网格建立桌面原生质感（对标 Linear / Notion / Craft 桌面端工艺）。
   - **去“后台表单感”**：禁止卡片套卡片与无层次表单堆砌；工作区统一采用 **Master-Detail（左列表 + 右沉浸主舞台）+ 按需可折叠 Inspector**。
3. **作者主权与审批可视化（ADR-001）**：
   - `补丁层（预览）` ≠ `草稿（Draft）` ≠ `提案（Proposal）` ≠ `正史（Canon）` / `受保护记忆（Memory）`；`Approved ≠ Applied`。
   - 视觉语法严格区分五态：**虚线边框** = AI 补丁（未入草稿）；**空心圆 ○** = 草稿；**琥珀菱形 ◆** = 待审批；**描边印章 ◇** = 已批准（待应用）；**实心印章 ▣** = 已应用正史。
4. **Creative Advisor 私密隔离**：Advisor 永远不进入上下文、历史记录、Command Center 明细或任何导出；UI 采用独立哑光隔间与细斜纹封条标识私密边界。
5. **2D 操作等价与真实状态**：空间测绘图谱与 2D 列表共享同一授权快照、选择、焦点与筛选；任何编辑与审批均不依赖空间画布；演示/占位数据绝不冒充真实作品状态。

---

## 2. 色彩系统、纯净海拔材质与双主题（WCAG 2.2 AA 验证）

### 2.1 海拔表面层次（无毛玻璃，全哑光）

| 层级 | Token | Dark（默认中性暗色） | Light（纯净浅色） | 用途 |
|---|---|---|---|---|
| **L0 应用基底** | `--surface-canvas` | `#0B0B0D` | `#F7F7F8` | 外壳背景、侧栏底板、工作区槽位 |
| **L1 面板与主舞台** | `--surface-panel` | `#111114` | `#FFFFFF` | 列表栏、阅读与正文编辑主面、审批 Diff 面板 |
| **L2 抬升表面 / 控件** | `--surface-elevated` | `#18181C` | `#F2F2F4` | 悬停项、输入控件底、工具栏分段控件、浮层弹窗 |
| **L3 选中与高亮表面** | `--surface-active` | `#222228` | `#E8E8EC` | 当前选中菜单、聚焦列表行、活动标签 |
| **私密房间层** | `--surface-advisor` | `#101013` | `#F4F3F1` | Creative Advisor 专用，2px 45° 细斜纹边界，禁用主强调色 |

### 2.2 核心语义 Token

| Token | Dark 值 | Light 值 | 用途 |
|---|---|---|---|
| `--ink-primary` | `#F4F4F6` | `#111113` | 标题、主正文、高优先级操作 |
| `--ink-body` | `#DCDCE2` | `#222226` | **长文正文专用**（暗色微降纯白，减轻长时间写作视觉眩光） |
| `--ink-secondary` | `#A1A1AA` | `#52525B` | 次级说明、标签、元信息 |
| `--ink-muted` | `#7E7E8A` | `#6E6E77` | 时间戳、占位符、快捷键提示（满足 AA 对比度） |
| `--border-subtle` | `rgba(255,255,255,0.08)` | `rgba(17,17,19,0.08)` | 1px 极细结构分割线 |
| `--border-control` | `rgba(255,255,255,0.22)` | `rgba(17,17,19,0.22)` | 输入框、按钮、复选框边界（满足非文本控件辨识度） |
| `--action-primary-bg` | `#F4F4F6` | `#111113` | 主按钮实心反差底（瑞士高对比极简风） |
| `--action-primary-fg` | `#0B0B0D` | `#FFFFFF` | 主按钮反色文字 |
| `--accent` | `#5E9BFF` | `#2563EB` | 键盘焦点环、活动轨道高亮、AI 运行指示、链接 |
| `--status-pending` | `#F59E0B` | `#B45309` | **专用于“待作者审批”** |
| `--status-applied` | `#34D399` | `#059669` | **专用于“已应用正史 / 校验通过”** |
| `--status-error` | `#F87171` | `#DC2626` | 错误、版本冲突、拒绝与危险操作 |
| `--focus-ring` | `0 0 0 2px var(--surface-panel), 0 0 0 4px var(--accent)` | 同左 | 双环键盘焦点轮廓（WCAG 2.4.13） |

> 支持全局暗/亮切换（`data-theme="dark" | "light"`，默认跟随系统并允许手动覆盖，同步设置 `color-scheme` 以适配原生滚动条与表单控件），以及正文区独立反色主题（`data-theme-prose`）。高对比模式（`forced-colors: active`）自动回退系统 `Canvas` / `CanvasText`。

---

## 3. 排版系统与中英文混排规范

- **平台字体栈**：
  - UI 无衬线：`'Inter Variable', 'Inter', 'Microsoft YaHei UI', 'PingFang SC', 'Noto Sans SC', system-ui, sans-serif`
  - 正文无衬线（100% DPI 默认）：`'Microsoft YaHei UI', 'PingFang SC', 'Noto Sans SC', sans-serif`
  - 正文衬线（可选切换，建议 ≥125% DPI 或 ≥17px）：`'Source Han Serif SC', 'Noto Serif SC', 'Songti SC', Georgia, serif`
  - 数据/代码/版本号/统计数字：`'JetBrains Mono', 'Cascadia Mono', Consolas, ui-monospace, monospace` + `font-variant-numeric: tabular-nums`
- **字号底线**：中文 UI 最小 **12px**，纯英文/数字快捷键与微徽标最小 **11px**；Windows 正文默认字重 400，标题 600，禁止过度加粗。
- **正文写作区专属排版尺**：
  - 版心使用 CSS `ic` 单位：`max-inline-size: calc(var(--measure, 38) * 1ic)`（默认每行 38 汉字，支持 32–42 调节）。
  - 默认字号 **17px**（支持 14–24px 调节与 `Ctrl+=` / `Ctrl+-` / `Ctrl+0` 快捷键）、行高 **1.85**、字距 `0.02em`、`line-break: strict`、首行缩进 `2em` 一键开关。

---

## 4. 空间测绘图谱（三层同心轨道）与 2D 等价视图

### 4.1 轨道结构与精密测绘视觉
- 视觉定位：**精密工程测绘盘 / 瑞士极简星图**（极细 1px 同心标尺圆环、中性灰阶节点、克制连线、清晰标签，取消发光球体与粒子特效）。
- **核心（Orbit 0）**：当前作品中枢（无作品时明确显示“未选择作品”与入口导航，不伪造业务对象）。
- **第一轨道（Orbit 1）**：人物（`character`）、世界实体（`world_entity`）、故事线（`story_arc`）。
- **第二轨道（Orbit 2）**：章节（`chapter`）、叙事事件（`narrative_event`）。
- **第三轨道（Orbit 3）**：伏笔（`foreshadowing`）、知识记录（`research`）。
- **连线**：仅由授权快照中的真实引用边生成，不因距离近而伪造连线。

### 4.2 状态三重编码（色盲友好，绝不单靠颜色）

| 状态 | 颜色 Token | 形状 / 图标 | 标签文字 |
|---|---|---|---|
| 活动 / 生成中 | `--accent` | 实心圆 + 细外环 | 进行中 |
| 待审批 | `--status-pending` | 实心菱形 ◆ | 待审 |
| 错误 / 冲突 | `--status-error` | 实心三角 ▲ | 冲突 |
| 草稿 | `--ink-secondary` 虚线 | 空心圆 ○ | 草稿 |
| 正史 | `--status-applied` / `--ink-primary` | 印章方框 ▣ | 正史 |
| 未回收伏笔 | `--ink-muted` | 空心 + `?` | 未回收 |

### 4.3 大规模长篇（200+ 节点）降噪与 2D 共享状态
- **视图模式**：支持「问题视图」（未回收伏笔、待审批、冲突、断档实体及其 1-hop 邻居）与「全景视图」一键切换。
- **密度治理**：每条轨道常驻 **`已展示 M/N`** 计数；同屏预算 120 节点，超出按类型/故事线聚类；聚焦时非关联节点降至 12% 透明度；`+`/`-` 调聚焦跳数（1/2/3-hop），`Ctrl+滚轮` 缩放。
- **2D 等价视图**：与图谱共享同一 `SpatialViewState`（筛选、视图模式、跳数、选中项），`L` 键无损切换；减弱动效或手动选择时默认打开 2D 列表。

---

## 5. 信息架构、19 页工作区与核心交互规范

### 5.1 19 页路由与侧栏分组
保留全部 19 个路由与深链接（`#/page?id&version&projectId&branchId`）不变；侧栏按创作频率重组，每项配置统一 `1.5px` Lucide 线性图标：
- **总览（顶部固定）**：`overview`（空间总览）、`projects`（作品库）
- **写作（主组展开）**：`writing`（写作工作台）、`studio`（创作工作室）、`plot`（剧情工作室）、`timeline`（时间线）、`outcomes`（成果与导出）
- **设定（展开）**：`characters`（人物工作室）、`world`（故事与世界观）、`research`（研究中心）、`memory`（记忆中心）
- **审批与 AI（展开）**：`approvals`（审批中心）、`advisor`（创作顾问）、`command`（Command Center）、`agents`（Agent 中心）
- **系统（默认折叠为“更多”）**：`style`（风格档案）、`extensions`（扩展中心）、`backups`（备份与恢复）、`settings`（设置）

### 5.2 核心工作区体验标准
- **写作工作台（`writing`）**：
  - 极简去工具化主舞台：左侧紧凑章节大纲栏 + 中间居中 `38ic` 纯净纸面编辑区 + 右侧按需开关 Inspector（上下文 / 连续性 / AI 起草 / 风格审校）。
  - 响应式四档三栏（最小 `800×600`）；专注模式 `F11` / 顶部开关进入 Zen（隐藏左右栏，保留极简字数与状态条，`Esc` 退出）；非主分支顶部 2px 细斜纹防呆条与分支名提示。
  - 后续在 Windows WebView2 中文 IME Spike 通过后演进至 CodeMirror 6。
- **审批中心（`approvals`）**：
  - Master-Detail 分栏：左侧待审与历史队列（带状态筛与快捷键 `J/K`），右侧沉浸审阅台。
  - 段落对齐 + **段落内按字/词级 Diff**（删除线 + 新增高亮），附带受影响范围、基线版本与证据来源。
  - 显式两步分离：`批准 (A)`（描边印章，未写入正史）→ `应用 (Shift+A)`（重验基线原子写入，实心印章）；高影响提案禁止批量审批。
- **Command Center（`command`）**：
  - 默认**普通作者模式**（运行中 / 待确认 / 预算余额 3 指标卡 + 一键暂停），右上角切**高级诊断模式**；工作流自主权统一采用描述性名称。
- **其余工作区**：统一遵循 Master-Detail + Inspector 布局，取消卡片套表单。

### 5.3 全局命令注册表与快捷键（Windows 中文 IME 防冲突）
- 单一 `CommandRegistry` 统一驱动 `Ctrl+K` 原生 `<dialog>` 命令面板（支持 `>` 动作 / `@` 页面与实体跳转 / 主题与视图切换）、`?` 快捷键速查表。
- **IME 守卫**：`event.isComposing === true` 或 `keyCode === 229` 时一律忽略；输入区焦点下禁用单键快捷键。
- **冲突黑名单**：严禁使用 `Ctrl+Space`、`Shift`、`Ctrl+.`、`Ctrl+Shift+F`、`Alt+A`、`Ctrl+Alt+*`。
- **核心快捷键**：`Ctrl+K` 命令面板、`?` 速查表、`G + W/O/C/D/P/T/R/A/V/M/E` 跨页跳转、`L` 切换 2D/图谱、`F11` 专注、`J/K/A/R/D/Shift+A` 审批操作。

---

## 6. 动效、图标、品牌资产与 8 态验收

- **动效**：仅保留利落的 `120ms / 180ms` `cubic-bezier(0.2, 0, 0, 1)` 淡入/滑移过渡，以及图谱必要时的弹簧阻尼收敛；禁用旋转、持续呼吸与装饰粒子；严格遵守 `prefers-reduced-motion: reduce`。
- **图标与资产**：全站统一 `16px / 18px`、`1.5px` 线宽 Lucide 线性图标（`src/ui/icons.ts` 集中导出）；`brand.logo` 仍经 `brand-assets.json` 校验并安全回退 `BrandLedgerMark`。
- **组件 8 态矩阵**：覆盖空态 / 加载 / 流式 / 冲突 / 离线 / 错误 / 减弱动效 / 键盘路径，适配 Windows `100%–200% DPI`、`800×600` 至 `1920×1080`、微软拼音/搜狗 IME 与 WCAG 2.2 AA。
