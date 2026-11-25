# P2-02 Project / Branch 隔离验收

2026-11-20 · **已实现并验证合成数据闭环。** 非正式发布接口，无 Canon、受保护 Memory、正式内容、分支合并或删除入口。

| 合成接口 | 最小可验证行为 |
|---|---|
| `POST /api/v1/acceptance/projects` | 作者持 `project.create` 创建项目及默认分支；一个事务写版本、审计和 Outbox。新资源不自动扩张会话权限。 |
| `GET/PATCH /api/v1/acceptance/projects/{project_id}` | 验证精确读或普通名称写授权及作者归属；修改要求命令 UUID 与基准版本。 |
| `GET/PATCH /api/v1/acceptance/projects/{project_id}/branches/{branch_id}` | 查询/改名同时校验作者、Project 与 Branch；不能用合法分支 ID 跨作品寻址。 |

领域类型和应用服务只依赖 Python 标准库；FastAPI 负责传输和身份，SQLAlchemy/SQLite 负责事务与约束。默认应用不挂载上述路由，正式共享 OpenAPI/TS 未变化；验收 OpenAPI 单独验证安全声明、错误响应和默认应用不可见。无 Outbox 事件派发、缓存或自动审批。

| 验收项 | 结果 |
|---|---|
| Project A 不能读/改 B，即使同一作者拥有两个作品 | **已验证**，越范围 `404`，B 名称不变；并测有精确 grant 但非所有者时仍拒绝。 |
| 同作品的 Branch A 不能查询或修改 Branch B | **已验证**，第二分支仅由合成夹具注入；拒绝后名称仍未改变。 |
| 不存在及不匹配归属 | **已验证**，缺失和错配返回同一 `404`；请求不能传 `author_id` 或改变归属，组合外键直接拒绝错配关系。 |
| 删除与更新约束 | **已验证**，SQLite 拒绝带引用的 Project/Branch 硬删除及分支跨项目重挂；API 无删除或重挂路由。 |
| 写入可靠性 | **已验证**，Outbox 触发器使创建、修改失败时，业务、版本、审计与事件计数均回滚。相同命令并发重放仅提交一次；同键异内容、两个基于同一旧版本的写入返回 `409`。 |
| 迁移、重启与恢复 | **已验证**，见[迁移报告](PHASE_2_PROJECT_DATABASE_RECOVERY_REPORT.md)。 |

**限制**：分支创建/切换、列表、归档、正式桌面操作与人审链路未开放；本地 SQLite 小样本的并发结果不代表容量测试。系统保留命令下次授权扩展点，不能用直接改库替代正式作者操作。
