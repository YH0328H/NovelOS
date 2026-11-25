# Phase 1-C：SQLite 与迁移

2026-11-19。SQLAlchemy 2.1.9、Alembic 1.20.1（PyPI 元数据均为 MIT，版本公告字段未列已知项，不等于全量审计）；uv 锁新增这两项及 Mako、MarkupSafe。`uv pip compile --extra dev --only-binary :all: --generate-hashes`、`uv pip sync --require-hashes` 通过。

应用 lifespan 持有惰性 SQLite engine、关闭时释放；Session 由调用者决定事务，连接启用外键并限定本地 SQLite URL。启动与健康请求不建库、不迁移。Alembic 只接受明确 `-x db=sqlite:///...`，初版没有业务表。测试以独立临时库运行，未接触真实数据。

`ruff check .`、`ruff format --check .`、`mypy novelos_api tests migrations`、`compileall`、`pytest --basetemp <新项目缓存目录>` 均退出 0，15 项通过。用真实 CLI 子进程验证缺少路径拒绝、两次升级、重开修订一致、降级、再升级和 Windows 文件释放。后续阶段不得将该结果作为真实 WebView2 验收。
