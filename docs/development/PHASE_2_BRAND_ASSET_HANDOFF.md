# Phase 2 品牌占位与替换接口

当前 **已实现** `brand.logo` 单一槽位：保留已有 `N` 标记和 favicon；无正式文件、无素材网络请求、无工作区数据或权限变动。适配 [整体交付规格](../reports/DESIGN_ASSET_INTEGRATION_SPEC.md)，不替代完整五域资产清单。Windows 应用图标仍走原有 Tauri ICO，不在本批替换。

Design 交付完整包后，工程审查授权与来源，从中挑选方形透明 PNG，32–512 px、最多 128 KiB，使用 `nos_brand_logo_v<major>-<minor>.png`。可编辑原稿和许可证据不混入发布目录；本槽位仅接受 PNG，SVG/GLB 和其他槽位待各自审查。

运行资产放 `apps/desktop/public/assets/brand/`；在 `apps/desktop/src/brand-assets.json` 记录 `schemaVersion: 1`、`status: "approved"`，及 `logo.file`、`sha256`（小写）、`bytes`、`approvalRef`、`licenseRef`。版本由文件名表达。构建检查本地普通文件、已审查引用、大小、SHA-256、PNG 首部及尺寸；不声称能验证版权或完整解码。上线前仍需在目标 WebView2 检查解码、清晰度和高 DPI。

运行时从应用静态路径加载审核后图片；未配置、清单不符合或图片失败均继续显示内置 `N`，不改变布局、标题、焦点或业务行为。回退到上一份已批准清单和对应文件，或恢复 `status: "placeholder"` / `logo: null` 后重新构建。本轮未接入正式包、未测真实图片在 WebView2 中的显示。
