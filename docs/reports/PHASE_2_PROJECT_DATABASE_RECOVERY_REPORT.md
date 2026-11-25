# Project Domain 数据库迁移与恢复

2026-11-20 · **仅合成数据，已验证**。测试分配全新 `.cache/p2-pytest-<UUID>/` 下的工作目录和数据库；没有读取、迁移或替换作者数据库。既有 `0001_foundation.py` 未改。

1. 基线测试创建独立文件，显式运行 `python -m alembic -x db=sqlite:///<absolute-synthetic-path> upgrade 0001_foundation`。先通过 `sqlite3.Connection.backup` 将只读打开的源库快照到新文件，再执行同一显式参数的 `upgrade head`。连接上 `BEGIN IMMEDIATE`，让 DDL 和 Alembic 修订号同事务工作；不在普通应用启动时运行迁移。
2. 升级新增 `authors`、`projects`、`branches`、`project_versions`、`project_audit`、`project_outbox`。确认 `upgrade head` 重复执行仍退出 `0`。故意预置冲突表，验证升级失败且不残留先创建的作者/作品表，版本号仍为 `0001_foundation`。
3. 分别将升级前快照、含合成作品的升级后快照恢复到**新路径**。恢复文件必须是新建目标，校验 `PRAGMA integrity_check` 返回 `ok` 且 `foreign_key_check` 为空；前者回到空的 `0001`，后者可启动、健康 `200`，由新会话读回作品。没有使用新快照覆盖原库。
4. 显式空库 `downgrade 0001_foundation` 再升级通过。**非空库降级故意失败**且不丢数据；离线降级同样禁止。数据恢复走已验证副本，不以删表降级当回滚。

**实际执行**：以上由 `tests/test_project_domain_acceptance.py` 和 `tests/test_database.py` 调用真实 SQLite 与 Alembic 子进程，成功命令断言退出 `0`，两类预期故障断言非 `0`。首轮两文件 10 项，最终全量 28 项退出 `0`。干净安装、公用数据目录、真实数据容量及原地恢复都未验证。**需要审批**：任何作者数据迁移、目录迁移或采用新的备份/保留策略前，单独确认停写、备份、独立恢复演练、回退与窗口。
