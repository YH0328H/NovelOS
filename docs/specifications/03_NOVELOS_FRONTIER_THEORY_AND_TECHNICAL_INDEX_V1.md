# NovelOS 前沿理论、技术参考与资料索引 V1.0

## 1. 文档定位

本文件是研究导航和技术雷达，不是依赖清单，也不是要求开发者追逐最新技术。目标是帮助 NovelOS 在长篇创作、长期记忆、多 Agent 协作、知识演化和可治理执行方面持续吸收成熟研究。

## 2. 研究分级

- **R0 基础规范**：标准、协议、官方 API 文档。
- **R1 成熟工程实践**：有稳定实现和生产使用经验。
- **R2 研究成果**：论文、评测基准和实验性方法。
- **R3 前沿探索**：新兴框架、未稳定协议和研究原型。

工程采用必须注明证据等级、成熟度、兼容性和维护风险。

## 3. 重点研究主题

### 3.1 长周期创作与上下文工程
研究固定上下文、动态上下文、按需检索、上下文压缩、记忆召回和信息遗忘。关注长上下文中的位置偏差、冲突信息和过时设定。NovelOS 应以 CIE 编译任务上下文，并为每次生成保存 Context Manifest。

### 3.2 长期记忆与个性化
研究分层记忆、事件记忆、语义记忆、程序性记忆、记忆评估和持续更新。NovelOS 的记忆必须可追溯、可修订、可回退，并与作品 Canon 分离。

### 3.3 Agent 与工具治理
研究 Agent 规划、工具调用、协作协议、运行时权限、任务恢复、评估和提示注入防护。重点不是 Agent 数量，而是职责边界、可验证契约和可控副作用。

### 3.4 动态知识与研究系统
研究 RAG、混合检索、知识图谱、来源溯源、证据冲突和知识更新。知识记录应标明 Verified、Provisional、Contested、Deprecated 状态及适用条件。

### 3.5 创作质量评价
研究自动评估、成对比较、事实一致性、叙事连贯性、作者偏好建模和人类反馈。质量维度应随任务变化，不将单一总分当作文学质量的绝对标准。

### 3.6 成本与缓存优化
研究模型路由、前缀缓存、检索缓存、上下文组件复用、预算预留和成本归因。任何优化都需通过质量回归测试，不得静默降低质量标准。

### 3.7 来源与过程溯源
研究 W3C PROV-O、OpenTelemetry、事件溯源和审计日志。NovelOS 需要回答：某项设定来自哪里、由谁/哪个 Agent 提出、何时被作者确认、影响了哪些章节。

## 4. 技术雷达

| 领域 | 候选技术/资料 | 当前建议 |
|---|---|---|
| 桌面应用 | Tauri 2 | Adopt |
| 前端 | React、TypeScript、Vite | Adopt |
| 编辑器 | Tiptap | Adopt |
| API | FastAPI、OpenAPI | Adopt |
| 数据持久化 | SQLite、SQLAlchemy、Alembic | Adopt |
| 全文检索 | SQLite FTS5 | Adopt |
| 向量检索 | pgvector | Defer |
| Agent Runtime | 自建 Runtime；LangGraph | 自建核心，框架 Adapt/Reference |
| 工作流持久化 | Temporal | Defer |
| 外部工具协议 | MCP | Adapt，逐项授权 |
| Agent 互操作 | A2A | Reference / Defer |
| 可观测性 | OpenTelemetry | Adapt |
| 知识溯源 | W3C PROV-O | Reference / Adapt |
| 模型统一接入 | LiteLLM 等 | Adapter 评估，不直接成为领域核心 |
| 图检索 | GraphRAG | Research / Defer |

## 5. 关键研究资料

1. Lost in the Middle：<https://aclanthology.org/2024.tacl-1.9/>。用于理解长上下文信息位置效应。
2. MemGPT：<https://arxiv.org/abs/2310.08560>。用于研究分层记忆与上下文管理。
3. LongMemEval：<https://proceedings.iclr.cc/paper_files/paper/2025/hash/d813d324dbf0598bbdc9c8e79740ed01-Abstract-Conference.html>。用于长期记忆能力评估参考。
4. Retrieval-Augmented Generation：<https://arxiv.org/abs/2005.11401>。RAG 基础研究。
5. GraphRAG：<https://www.microsoft.com/en-us/research/publication/from-local-to-global-a-graph-rag-approach-to-query-focused-summarization/>。图结构检索研究。
6. AgentBench：<https://proceedings.iclr.cc/paper_files/paper/2024/hash/e9df36b21ff4ee211a8b71ee8b7e9f57-Abstract-Conference.html>。Agent 能力评估参考。
7. ARES：<https://aclanthology.org/2024.naacl-long.20/>。RAG 评估参考。
8. NIST GenAI Profile：<https://doi.org/10.6028/NIST.AI.600-1>。生成式 AI 风险管理。
9. OWASP GenAI：<https://genai.owasp.org/>。生成式 AI 与 Agent 安全风险。
10. MCP：<https://modelcontextprotocol.io/>。外部工具与资源连接协议。
11. A2A：<https://a2a-protocol.org/v1.0.0/>。Agent 互操作协议。
12. W3C PROV-O：<https://www.w3.org/TR/prov-o/>。数据来源与过程溯源模型。

## 6. 研究转化流程

Research → Evidence Review → NovelOS Impact Assessment → ADR → Specification Update → Prototype → Evaluation → Adopt / Adapt / Defer / Reject。

研究结论必须说明：解决的问题、证据来源、适用条件、性能与成本影响、安全影响、替代方案、回退方式。未经评估的前沿技术不得进入核心运行路径。

## 7. 持续维护机制

每次技术评估记录检查日期和版本。对仍处于 Development、Preview、Experimental 状态的规范或 API，必须在实施前重新核对官方文档与实际工具链兼容性。资料索引的更新不代表 NovelOS 架构自动更新。
