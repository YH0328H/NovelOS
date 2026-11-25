# NovelOS 工程规范

## 格式与检查

提交小步增量，源码与说明保持一致。前端 TypeScript 严格模式，`npm run lint`、`npm run format:check`、`npm run type-check`、`npm test`、`npm run build`；Prettier 统一格式，自动格式化前检查差异，不把 Starter 的全量格式化夹在业务变更里。后端 Ruff lint/format、mypy、pytest；配置见 `pyproject.toml`。测试区分 unit、integration、contract、workflow、security、quality。基础阶段至少有健康测试、前端入口烟测、类型检查和真实构建；入口静态烟测不得替代浏览器或真实服务检查。

## 日志和请求关联

目标契约为 JSON 行：`timestamp`（UTC ISO 8601）、`level`、`service`、`environment`、`event`、`message`、`correlation_id`、可选 `duration_ms` 和有授权的资源引用。每个请求生成或校验关联 ID（可接受受限格式的 `X-Correlation-ID`，否则重新生成）；在响应头、错误体及同请求内的日志沿用同一 ID。避免内容/密钥/完整提示词、请求体、令牌、堆栈或本地路径泄露；错误详细栈仅用于经过脱敏和访问控制的开发诊断。

## API 错误

错误体 `{"code":"STABLE_CODE","message":"安全、可读的提示","details":null,"correlation_id":"..."}`。校验错误仅返回受限字段级细节；未处理异常统一 500 通用响应；401/403 与存在性隐藏按安全策略；版本冲突建议 409。不要改变现有成功健康响应作为顺手重构。Phase 0 要验证同 ID 和代表性 4xx/500 路径；本轮仅定规范，运行时中间件和契约负例未实施。

## 版本与 CI

`main` 仅接受经审核的稳定版本；`develop` 集成；`feature/*` 与 `fix/*` 从 `develop` 开始。小步提交并按变更风险保留回滚点；锁文件与清单同提交，不手工编辑完整性哈希。仓库远端与 CI 尚未配置；本地命令经验证后同步到指定托管 CI，首批为 Windows 干净环境、锁定安装、格式/lint/类型/测试/构建、无密钥。尚未运行的工作流不能视为验收。开始正式发布后再设置标签和保护规则，不在本次初始化擅加远端。
