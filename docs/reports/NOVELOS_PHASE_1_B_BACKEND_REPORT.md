# Phase 1-B：后端基础

2026-11-19。`main.py` 采用 `create_app(Settings)` 和 lifespan；配置、启动状态、CORS 和日志环境按实例装配。`health.py` 以同一模型支持 `/api/v1/health` 和兼容 `/health`。保留 `/docs`、统一错误和关联 ID；未引入依赖、数据库访问或隐式迁移。

Python 3.12.16：`ruff check .`、`ruff format --check .`、`mypy novelos_api tests`、`compileall -q novelos_api tests` 均退出 0。`pytest --basetemp <项目缓存的唯一目录>` 退出 0，11 项通过；保留既有 TestClient 弃用提示。初次 Ruff 报格式，mypy 拒绝私有 `_env_file` 关键字，已改用临时目录隔离；Windows 原 pytest 临时目录无访问权限，改用项目缓存未修改系统权限。下一步 1-C 独立验证数据库生命周期和显式迁移。关联提交以本文件首次入库的 Git 记录为准。
