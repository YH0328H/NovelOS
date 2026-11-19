# NovelOS 工程与技术参考附录 V1.0

## 1. 用途

本附录为工程实现提供技术选型依据、设计模式和参考资料。它不是要求无条件采用所有列出的技术。每项技术必须结合 MVP 需求、维护成本、运行环境和测试结果评估。

## 2. 采用分级

- **Adopt**：作为当前工程基线采用。
- **Adapt**：吸收思想或接口，保留 NovelOS 自有实现。
- **Reference**：用于研究和设计参考，不作为运行依赖。
- **Defer**：暂缓，待需求或规模达到阈值再评估。
- **Reject**：不适合当前目标或风险不可接受。

技术采用流程：Research → Technical Assessment → ADR → Specification Update → Implementation → Testing。研究资料不能直接改变已确认架构。

## 3. 架构与领域建模

参考领域驱动设计（DDD）、模块化单体、Ports and Adapters / Hexagonal Architecture、Clean Architecture。领域层不依赖 FastAPI、SQLAlchemy、具体模型 SDK 或 Agent 框架。应用层编排用例，基础设施层实现数据库、文件、模型和外部工具适配器。

## 4. Agent 与多智能体

区分 Agent、Skill、Tool、Workflow。Agent 负责目标导向决策；Skill 封装可复用专业能力；Tool 执行受控副作用；Workflow 定义可观察的步骤和依赖。Agent 之间通过明确输入输出契约协作，禁止隐式共享全部上下文。

MVP 采用自建轻量 Runtime。LangGraph 等可通过 Adapter 评估，不得将第三方框架状态对象直接作为领域数据模型。

## 5. 工作流与持久化执行

任务使用 DAG 表达依赖，状态持久化到数据库。初期由数据库任务表与后台 worker 执行，配合重试、超时、幂等键和失败分类。Temporal 可作为未来长周期、跨进程工作流的参考；当前不因“可能需要”而提前引入。

## 6. 上下文工程与记忆

参考长上下文研究、分层记忆、检索增强和上下文压缩实践。CIE 负责按任务编译上下文，而不是简单拼接所有资料。上下文必须携带来源、版本、权威性、时间和用途。

Memory 与 Canon 分离：Memory 是可演进的经验/摘要/偏好记录；Canon 是作者确认的作品事实。Memory 更新不得自动覆盖 Canon。

## 7. RAG 与知识图谱

先建立可靠的文档切分、元数据、全文检索和来源追踪，再评估向量检索与图检索。SQLite FTS5 适合 MVP 的本地全文检索。pgvector、GraphRAG 等列为后续研究对象，不应在需求尚未验证时增加部署负担。

## 8. 模型接入与资源优化

通过 Model Gateway 统一 generate、stream、embed、get_model_info 等能力。Provider Adapter 声明模型能力、上下文窗口、缓存支持、价格和限制。模型路由应考虑任务复杂度、质量门槛、预算和可用性。

资源优化目标不是单纯减少 Token，而是提升单位成本下的有效成果质量。记录输入、输出、缓存读写、模型、Agent、任务、失败重试和实际费用。

## 9. 数据、事件与版本

数据库是元数据和事务状态的事实来源；长文本可存文件系统并由数据库保存引用、校验值和版本信息。采用 Alembic 管理迁移。关键状态变更写入审计记录与 Outbox 事件。MVP 不需要 Kafka。

SQLite WAL 仅用于适当的本地文件系统场景，不应把 WAL 数据库放在网络共享文件系统上。需核对 Tauri 与 Python 实际使用的 SQLite 版本及相关修复状态。

## 10. 可观测性与质量评估

记录 Trace、Task、AgentRun、ToolCall、ModelCall、ContextManifest 和 Proposal 之间的关联。OpenTelemetry GenAI 语义约定可作映射参考，但需检查其稳定性标记。质量评估按任务类型设计维度，结合自动评估、独立专业评估和作者验收，不以单一模型自评分数作为最终结论。

## 11. 安全与治理

采用最小权限、显式授权、Project 隔离、输入输出校验、工具白名单、敏感操作审批和完整审计。MCP 等外部工具接入必须登记来源、能力、权限、版本和信任边界。Agent 不得通过提示注入或工具返回内容扩大自身权限。

## 12. 桌面与前后端工程

Tauri 2 + React + TypeScript 作为桌面基线；FastAPI 提供本地 API。前端 API 类型应由共享契约或 OpenAPI 生成，避免手工漂移。长任务状态先通过轮询或 SSE 实现，按实际体验再优化。

## 13. 参考资料索引

- MCP：<https://modelcontextprotocol.io/>；规范：<https://spec.modelcontextprotocol.io/>
- A2A：<https://a2a-protocol.org/v1.0.0/>
- OpenTelemetry：<https://opentelemetry.io/>；GenAI 约定：<https://github.com/open-telemetry/semantic-conventions-genai>
- Temporal：<https://docs.temporal.io/>
- LangGraph Persistence：<https://docs.langchain.com/oss/python/langgraph/persistence>
- NIST AI RMF / GenAI Profile：<https://doi.org/10.6028/NIST.AI.600-1>
- OWASP GenAI：<https://genai.owasp.org/>
- W3C PROV-O：<https://www.w3.org/TR/prov-o/>
- OpenAPI：<https://spec.openapis.org/oas/>
- JSON Schema：<https://json-schema.org/specification>
- SQLite WAL：<https://www.sqlite.org/wal.html>
- pgvector：<https://github.com/pgvector/pgvector>
- LiteLLM：<https://docs.litellm.ai/docs/>
- Lost in the Middle：<https://aclanthology.org/2024.tacl-1.9/>
- MemGPT：<https://arxiv.org/abs/2310.08560>
- LongMemEval：<https://proceedings.iclr.cc/paper_files/paper/2025/hash/d813d324dbf0598bbdc9c8e79740ed01-Abstract-Conference.html>
- RAG：<https://arxiv.org/abs/2005.11401>
- GraphRAG：<https://www.microsoft.com/en-us/research/publication/from-local-to-global-a-graph-rag-approach-to-query-focused-summarization/>
- AgentBench：<https://proceedings.iclr.cc/paper_files/paper/2024/hash/e9df36b21ff4ee211a8b71ee8b7e9f57-Abstract-Conference.html>
- ARES：<https://aclanthology.org/2024.naacl-long.20/>
- Tauri：<https://v2.tauri.app/>；React：<https://react.dev/>；Tiptap：<https://tiptap.dev/>
- FastAPI：<https://fastapi.tiangolo.com/>；SQLAlchemy：<https://docs.sqlalchemy.org/>；Alembic：<https://alembic.sqlalchemy.org/>

## 14. 资料维护

资料条目记录标题、机构/作者、URL、版本或发布日期、访问日期、状态、NovelOS 相关性和采用结论。参考资料更新只触发评估，不自动修改架构。所有重要技术变更通过 ADR 留痕。
