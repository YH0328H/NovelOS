# NovelOS Design 素材集成规格

2026-11-20 · WP-04 · **建议，未实现**。本文件细化交付接口，不修改已批准的视觉方向、空间入口或运行预算。依据 [ADR-002](../architecture/decisions/ADR-002-SPATIAL-NEURAL-INTERFACE.md)、[ADR-003](../architecture/decisions/ADR-003-FRONTEND-RENDERING-ARCHITECTURE.md)和[视觉资产规范](../design/NOVELOS_VISUAL_ASSET_SPEC_V1.md)。工程负责占位与集成，Design 负责正式素材源文件及授权。

## 边界与并行策略

1. 工程先定义稳定语义槽位，如 `brand.logo`、`brand.app_icon`、`spatial.core`、`spatial.anchor.projects` 和五域其余锚点；它们不是业务对象 ID。以本地 SVG 线图标、CSS、程序几何顶上，加入占位包标记；不复制造型、参考工程素材或用未来 Logo 表示已获品牌批准。
2. 应用统一解析 `assetId → validated local descriptor → 2D/3D renderer`，本地构建期装包、运行时按需延迟加载 3D。React DOM 保留标题、点击区、焦点和命令；渲染器仅订阅同一只读投影，切换包不会改变选择、权限、路径或数据库。
3. 占位/正式是素材属性，演示/真实是数据属性，两者独立。原型合成数据必须在独立模式持续显示「演示数据」；真实作品和后端事实不得被演示项补齐；真实会话使用占位素材仍展示真实数据。禁止因 WebGL 失败重放业务写入。

## 建议交付包

| 项目 | 约定 |
|---|---|
| 结构 | 单一版本化交付包：`manifest.json`、`runtime/`、`sources/`、`LICENSES/`、`CHANGELOG.md`。只将通过校验的运行素材和授权信息随应用发布；`.blend` 等原稿不入应用资产目录。 |
| 清单 | 包级 `schemaVersion`、`packVersion`、`status`（`placeholder` 或 `approved`）；条目：`assetId`、相对 `path`、版本、媒体类型、字节、SHA-256、尺寸或面数/材质、`fallbackAssetId`、源/授权、作者、修改记录、导出工具、用途、批准记录。正式状态须对应可追溯批准，不能由文件名推断。 |
| ID 和版本 | 语义槽位稳定；文件 `nos_<kind>_<name>_v<major>-<minor>[-lod<n>].<ext>`，ASCII 小写。相同版本和不同哈希视为错误；兼容替换增次版本，槽位/契约不兼容变更加主版本并需审查。 |
| Logo 与图标 | 工具内本地 SVG，使用明确 `viewBox`，无脚本或外部引用，图标按 16/20/24px 检查；Windows ICO 建议准备 16/32/48/256px；Logo 交付主版和单色版，核对小尺寸与高 DPI。不用贴图承载可访问文本。 |
| 3D 与纹理 | glTF 2.0 GLB、Y-up、统一比例和中心枢轴；核心 ≤8k 三角面/4 材质/600 KiB，单域 ≤2k/2/180 KiB。纹理默认 512、上限 1024，BaseColor sRGB，Normal/ORM 线性；可选环境图 ≤512px/400 KiB。压缩只有在解码及回退实测后才采用。 |
| 声音 | 可选 OGG/WAV，单条 ≤1 秒，缺省静音，不作为唯一通知，不进 Phase 2 主线。 |

## 接入与回退验收

- **待验证**：解包先校验所有目标路径在指定根内；拒绝绝对路径、`..`、外部 URI、符号链接、错误类型、重复 ID、哈希不符、缺授权或循环 fallback。运行时禁止远端拉取，不需要给渲染器额外文件权限。正式包以整包切换版本，保留上一个已批准包；未通过校验不替换，缺单个资源时回退至本地内置对应槽位／纯文本。
- **待验证**：真实 Windows x64 Tauri WebView2，普通用户、iGPU、1080p、100%/150% DPI 和小窗。冷首屏资产 ≤2 MiB（不含 JS）；2D 优先可操作。60 节点/180 边、30 秒平移缩放采样 p95 帧时间 ≤33 ms；默认不常驻粒子、空闲停帧；20 次切换不遗留场景资源。记录 GPU、WebView2、DPI、像素比和峰值。GPU 丢失、低帧率或用户选择时保留选中、过滤和焦点退回 2D。
- **需要审批**：P2-D1 接口纳入工程的时间、P2-D2 原型范围、正式素材授权和 3D 依赖采用各自确认。没有素材清单、性能测量或工作区运行证据在本轮被标记通过。
