import { useEffect, useState, type ChangeEvent } from 'react';
import type { DesktopOperations } from '../../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from '../workspace-api';
import { ConfirmButton } from './ConfirmPopover';
import { BookOpen, Brain, FileText, Network, Plus, Search, Sparkles } from './icons';
import { useToast } from './ToastProvider';

type Scope = { projectId: string; branchId: string };
type HubTab = 'lorebook' | 'memgraph' | 'rag' | 'mcp';

type LoreEntry = DesktopOperations['lorebook.list'][1][number];
type LoreSim = DesktopOperations['lorebook.activate'][1];
type MemAtom = DesktopOperations['memgraph.atomsList'][1][number];
type TempEdge = DesktopOperations['memgraph.edgesList'][1][number];
type RagDoc = DesktopOperations['rag.docList'][1][number];
type RagHit = DesktopOperations['rag.search'][1][number];
type McpServer = DesktopOperations['mcp.serverList'][1][number];

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function LoreProgressions({ scope, id }: { scope: Scope; id: string }) {
  const [edges, setEdges] = useState<DesktopOperations['lorebook.progressions'][1]>();
  const [error, setError] = useState('');
  const { projectId, branchId } = scope;

  useEffect(() => {
    let current = true;
    void workspace('lorebook.progressions', { projectId, branchId, id })
      .then((result) => {
        if (current) setEdges(result);
      })
      .catch((cause) => {
        if (current) setError(explain(cause));
      });
    return () => {
      current = false;
    };
  }, [projectId, branchId, id]);

  if (error) return <p role="alert">{error}</p>;
  if (!edges) return <small role="status">正在读取章节演变…</small>;
  if (!edges.length) return <small>暂无匹配的时序记录。</small>;
  return (
    <ol>
      {edges.map((edge) => (
        <li key={edge.id}>
          第 {edge.validFromChapter} 章起：{edge.sourceEntity} {edge.relation} {edge.targetEntity}
          {' → '}
          {edge.validToChapter === null ? '持续有效' : `第 ${edge.validToChapter} 章失效`}
        </li>
      ))}
    </ol>
  );
}

export function MemoryKnowledgeHub({
  scope,
  readOnly = false,
  initialTab = 'lorebook',
}: {
  scope: Scope;
  readOnly?: boolean;
  initialTab?: HubTab;
}) {
  const toast = useToast();
  const [tab, setTab] = useState<HubTab>(initialTab);
  const [error, setError] = useState('');

  // Lorebook state
  const [entries, setEntries] = useState<LoreEntry[]>([]);
  const [lbTitle, setLbTitle] = useState('');
  const [lbKeys, setLbKeys] = useState('');
  const [lbSecKeys, setLbSecKeys] = useState('');
  const [lbLogic, setLbLogic] = useState<'OR' | 'AND' | 'REGEX'>('OR');
  const [lbContent, setLbContent] = useState('');
  const [lbSample, setLbSample] = useState('');
  const [lbSim, setLbSim] = useState<LoreSim | null>(null);
  const [savingVisibility, setSavingVisibility] = useState<string>();
  const [openProgression, setOpenProgression] = useState<string>();

  // Temporal Memory & Graph state
  const [atoms, setAtoms] = useState<MemAtom[]>([]);
  const [board, setBoard] = useState<DesktopOperations['memgraph.foreshadowingBoard'][1]>();
  const [edges, setEdges] = useState<TempEdge[]>([]);
  const [chapterFilter, setChapterFilter] = useState<string>('');
  const [atomTier, setAtomTier] = useState<'core' | 'recall' | 'archival'>('core');
  const [atomTitle, setAtomTitle] = useState('');
  const [atomContent, setAtomContent] = useState('');
  const [edgeSrc, setEdgeSrc] = useState('');
  const [edgeRel, setEdgeRel] = useState('');
  const [edgeTgt, setEdgeTgt] = useState('');
  const [edgeFrom, setEdgeFrom] = useState('1');
  const [recallSeeds, setRecallSeeds] = useState('');
  const [recallChapter, setRecallChapter] = useState('10');
  const [recalled, setRecalled] = useState<(TempEdge & { hop: number })[] | null>(null);

  // Document RAG state
  const [docs, setDocs] = useState<RagDoc[]>([]);
  const [ragQuery, setRagQuery] = useState('');
  const [ragHits, setRagHits] = useState<RagHit[]>([]);
  const [importing, setImporting] = useState(false);

  // MCP Server state
  const [servers, setServers] = useState<McpServer[]>([]);
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<'stdio' | 'streamable_http' | 'sse'>('stdio');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpEndpoint, setMcpEndpoint] = useState('');
  const [mcpAuthHeader, setMcpAuthHeader] = useState('');
  const [inspectedTools, setInspectedTools] = useState<
    Record<string, { name: string; description: string; readOnly: boolean }[]>
  >({});

  useEffect(() => {
    setError('');
    if (tab === 'lorebook') {
      void workspace('lorebook.list', scope)
        .then(setEntries)
        .catch((c) => setError(explain(c)));
    } else if (tab === 'memgraph') {
      let current = true;
      setBoard(undefined);
      const ch = chapterFilter.trim() ? Number(chapterFilter) : undefined;
      void Promise.all([
        workspace('memgraph.atomsList', scope),
        workspace('memgraph.foreshadowingBoard', scope),
        workspace('memgraph.edgesList', { ...scope, ...(ch ? { chapterNum: ch } : {}) }),
      ])
        .then(([a, pending, e]) => {
          if (!current) return;
          setBoard(pending);
          setAtoms(a);
          setEdges(e);
        })
        .catch((c) => current && setError(explain(c)));
      return () => {
        current = false;
      };
    } else if (tab === 'rag') {
      void workspace('rag.docList', scope)
        .then(setDocs)
        .catch((c) => setError(explain(c)));
    } else if (tab === 'mcp') {
      void workspace('mcp.serverList', scope)
        .then(setServers)
        .catch((c) => setError(explain(c)));
    }
  }, [tab, scope.projectId, scope.branchId, chapterFilter]);

  async function saveLoreEntry() {
    const keys = lbKeys
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!lbTitle.trim() || keys.length === 0 || !lbContent.trim()) {
      setError('请填写词条标题、至少一个触发关键词与内容。');
      return;
    }
    setError('');
    try {
      const saved = await workspace('lorebook.save', {
        ...scope,
        title: lbTitle.trim(),
        keys,
        secondaryKeys: lbSecKeys
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
        logic: lbLogic,
        recursiveEnabled: true,
        content: lbContent.trim(),
      });
      setEntries((prev) => [saved, ...prev.filter((i) => i.id !== saved.id)]);
      setLbTitle('');
      setLbKeys('');
      setLbSecKeys('');
      setLbContent('');
      toast.push(`已保存世界书词条「${saved.title}」`, { tone: 'success' });
    } catch (c) {
      setError(explain(c));
    }
  }

  async function runLoreSim() {
    if (!lbSample.trim()) return;
    setError('');
    try {
      const res = await workspace('lorebook.activate', { ...scope, sampleText: lbSample });
      setLbSim(res);
    } catch (c) {
      setError(explain(c));
    }
  }

  async function toggleAiVisibility(item: LoreEntry) {
    setSavingVisibility(item.id);
    setError('');
    try {
      const saved = await workspace('lorebook.save', {
        ...scope,
        id: item.id,
        title: item.title,
        keys: item.keys,
        secondaryKeys: item.secondaryKeys,
        logic: item.logic,
        scanDepth: item.scanDepth,
        recursiveEnabled: item.recursiveEnabled,
        priority: item.priority,
        tokenBudget: item.tokenBudget,
        content: item.content,
        enabled: !item.enabled,
      });
      setEntries((previous) => previous.map((entry) => (entry.id === saved.id ? saved : entry)));
      setLbSim(null);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setSavingVisibility(undefined);
    }
  }

  async function saveAtom() {
    if (!atomTitle.trim() || !atomContent.trim()) return;
    setError('');
    try {
      const saved = await workspace('memgraph.atomSave', {
        ...scope,
        tier: atomTier,
        title: atomTitle.trim(),
        content: atomContent.trim(),
        chapterNum: Number(edgeFrom) || 1,
      });
      setAtoms((prev) => [saved, ...prev.filter((i) => i.id !== saved.id)]);
      setAtomTitle('');
      setAtomContent('');
      toast.push(`已记录 ${atomTier} 记忆卡片`, { tone: 'success' });
    } catch (c) {
      setError(explain(c));
    }
  }

  async function saveEdge() {
    if (!edgeSrc.trim() || !edgeRel.trim() || !edgeTgt.trim()) return;
    setError('');
    try {
      const saved = await workspace('memgraph.edgeSave', {
        ...scope,
        sourceEntity: edgeSrc.trim(),
        relation: edgeRel.trim(),
        targetEntity: edgeTgt.trim(),
        validFromChapter: Math.max(1, Number(edgeFrom) || 1),
      });
      setEdges((prev) => [...prev, saved]);
      setEdgeSrc('');
      setEdgeRel('');
      setEdgeTgt('');
      toast.push('已写入时序关系边', { tone: 'success' });
    } catch (c) {
      setError(explain(c));
    }
  }

  async function runRecall() {
    const seeds = recallSeeds
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (seeds.length === 0) return;
    setError('');
    try {
      const res = await workspace('memgraph.recall', {
        ...scope,
        seedEntities: seeds,
        chapterNum: Math.max(1, Number(recallChapter) || 1),
        maxHops: 2,
      });
      setRecalled(res.edges);
    } catch (c) {
      setError(explain(c));
    }
  }

  async function handleFileUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setError('');
    try {
      const buf = await file.arrayBuffer();
      const doc = await workspace('rag.docImport', {
        ...scope,
        filename: file.name,
        contentBase64: arrayBufferToBase64(buf),
      });
      setDocs((prev) => [doc, ...prev]);
      toast.push(`已导入《${doc.filename}》（切分为 ${doc.chunkCount} 块）`, { tone: 'success' });
    } catch (c) {
      setError(explain(c));
    } finally {
      setImporting(false);
      event.target.value = '';
    }
  }

  async function runRagSearch() {
    if (!ragQuery.trim()) return;
    setError('');
    try {
      const hits = await workspace('rag.search', { ...scope, query: ragQuery.trim(), topK: 8 });
      setRagHits(hits);
    } catch (c) {
      setError(explain(c));
    }
  }

  async function saveMcpServer() {
    if (!mcpName.trim()) return;
    setError('');
    try {
      const saved = await workspace('mcp.serverSave', {
        ...scope,
        name: mcpName.trim(),
        transport: mcpTransport,
        command: mcpCommand.trim(),
        args: mcpArgs
          .split(/\s+/)
          .map((s) => s.trim())
          .filter(Boolean),
        endpoint: mcpEndpoint.trim(),
        headers: mcpAuthHeader.trim() ? { Authorization: mcpAuthHeader.trim() } : {},
      });
      setServers((prev) => [saved, ...prev.filter((s) => s.id !== saved.id)]);
      setMcpName('');
      setMcpCommand('');
      setMcpArgs('');
      setMcpEndpoint('');
      setMcpAuthHeader('');
      toast.push(`已保存 MCP 服务「${saved.name}」`, { tone: 'success' });
    } catch (c) {
      setError(explain(c));
    }
  }

  async function inspectServer(id: string) {
    setError('');
    try {
      const tools = await workspace('mcp.serverInspect', { ...scope, id });
      setInspectedTools((prev) => ({ ...prev, [id]: tools }));
      toast.push(`探测到 ${tools.length} 个 MCP 工具`, { tone: 'success' });
    } catch (c) {
      setError(explain(c));
    }
  }

  return (
    <div className="agent-workbench-root">
      <div className="spatial-segmented" role="tablist" aria-label="知识、记忆与工具中枢">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'lorebook'}
          aria-pressed={tab === 'lorebook'}
          onClick={() => setTab('lorebook')}
        >
          <BookOpen size={13} strokeWidth={1.7} aria-hidden="true" />
          <span>递归世界书 ({entries.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'memgraph'}
          aria-pressed={tab === 'memgraph'}
          onClick={() => setTab('memgraph')}
        >
          <Brain size={13} strokeWidth={1.7} aria-hidden="true" />
          <span>时序记忆图谱</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'rag'}
          aria-pressed={tab === 'rag'}
          onClick={() => setTab('rag')}
        >
          <FileText size={13} strokeWidth={1.7} aria-hidden="true" />
          <span>文档知识库 RAG</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'mcp'}
          aria-pressed={tab === 'mcp'}
          onClick={() => setTab('mcp')}
        >
          <Network size={13} strokeWidth={1.7} aria-hidden="true" />
          <span>MCP 工具 (stdio/HTTP)</span>
        </button>
      </div>

      {error && <p role="alert">{error}</p>}

      {tab === 'lorebook' && (
        <div className="channel-studio-grid">
          <section className="channel-editor-card">
            <h3>新增递归世界书词条</h3>
            <div className="channel-form-grid">
              <label className="channel-field">
                <span>词条名称</span>
                <input
                  value={lbTitle}
                  disabled={readOnly}
                  onChange={(e) => setLbTitle(e.target.value)}
                  placeholder="例如：玄铁匕首 / 隐秘结社"
                />
              </label>
              <label className="channel-field">
                <span>匹配逻辑</span>
                <select
                  value={lbLogic}
                  disabled={readOnly}
                  onChange={(e) => setLbLogic(e.target.value as 'OR' | 'AND' | 'REGEX')}
                >
                  <option value="OR">OR（任一主词触发）</option>
                  <option value="AND">AND（主词 + 副词同时出现）</option>
                  <option value="REGEX">REGEX（正则匹配）</option>
                </select>
              </label>
              <label className="channel-field is-wide">
                <span>主触发词（逗号分隔）</span>
                <input
                  value={lbKeys}
                  disabled={readOnly}
                  onChange={(e) => setLbKeys(e.target.value)}
                  placeholder="玄铁匕首, 断刃"
                />
              </label>
              {lbLogic === 'AND' && (
                <label className="channel-field is-wide">
                  <span>副触发词（逗号分隔）</span>
                  <input
                    value={lbSecKeys}
                    disabled={readOnly}
                    onChange={(e) => setLbSecKeys(e.target.value)}
                    placeholder="林越, 暗巷"
                  />
                </label>
              )}
              <label className="channel-field is-wide">
                <span>设定正文（可提及关联词以触发 3 层递归级联唤醒）</span>
                <textarea
                  rows={4}
                  value={lbContent}
                  disabled={readOnly}
                  onChange={(e) => setLbContent(e.target.value)}
                  placeholder="输入详细设定；若正文包含另一词条的关键词，将自动级联唤醒…"
                />
              </label>
            </div>
            <button
              type="button"
              className="swiss-btn is-primary"
              disabled={readOnly}
              onClick={() => void saveLoreEntry()}
            >
              <Plus size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>保存词条</span>
            </button>

            <div className="channel-list" style={{ marginTop: 8 }}>
              {entries.map((item) => (
                <div key={item.id} className="routing-item">
                  <div className="work-row" style={{ justifyContent: 'space-between' }}>
                    <button
                      type="button"
                      className="swiss-btn"
                      aria-expanded={openProgression === item.id}
                      onClick={() =>
                        setOpenProgression((current) => (current === item.id ? undefined : item.id))
                      }
                    >
                      {item.title} · [{item.logic}]
                    </button>
                    <ConfirmButton
                      label="删除"
                      confirmLabel="确认"
                      danger
                      disabled={readOnly || savingVisibility === item.id}
                      onConfirm={() => {
                        void workspace('lorebook.delete', { ...scope, id: item.id }).then(() =>
                          setEntries((prev) => prev.filter((x) => x.id !== item.id)),
                        );
                      }}
                    />
                  </div>
                  <small className="work-note">触发词：{item.keys.join('、')}</small>
                  <p style={{ margin: 0, fontSize: 12.5 }}>{item.content}</p>
                  <label className="work-row">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={!item.enabled}
                      disabled={readOnly || savingVisibility !== undefined}
                      onChange={() => void toggleAiVisibility(item)}
                    />
                    <span>对 AI 隐藏（Exclude from AI）</span>
                  </label>
                  {!item.enabled && (
                    <small className="work-note">仅作者可见，绝不注入 AI 上下文</small>
                  )}
                  {openProgression === item.id && (
                    <section aria-label="章节演变（Progressions）">
                      <h4>章节演变（Progressions）</h4>
                      <LoreProgressions
                        key={`${scope.projectId}/${scope.branchId}/${item.id}`}
                        scope={scope}
                        id={item.id}
                      />
                    </section>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className="channel-editor-card">
            <h3>实时递归激活模拟器</h3>
            <p className="work-note" style={{ margin: 0 }}>
              粘贴一段正在写的章节正文，测试哪些世界书词条会被直接触发或经多跳递归唤醒。
            </p>
            <textarea
              rows={5}
              value={lbSample}
              onChange={(e) => setLbSample(e.target.value)}
              placeholder="输入一段正文测试触发效果…"
            />
            <button
              type="button"
              className="swiss-btn is-primary"
              onClick={() => void runLoreSim()}
            >
              <Sparkles size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>模拟递归唤醒</span>
            </button>
            {lbSim && (
              <div className="channel-list">
                <span className="watermark-pill">
                  共唤醒 {lbSim.activated.length} 条 · 占用 {lbSim.totalTokens} / {lbSim.budget}{' '}
                  tokens
                </span>
                {lbSim.activated.map((hit) => (
                  <div key={hit.id} className="routing-item">
                    <strong>
                      {hit.title}（{hit.depth === 0 ? '直接命中' : `第 ${hit.depth} 层递归唤醒`}）
                    </strong>
                    <small className="work-note">
                      命中词：{hit.matchedKeys.join(', ')} · {hit.tokens} tok
                    </small>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'memgraph' && (
        <div className="channel-studio-grid">
          <section className="channel-editor-card" style={{ gridColumn: '1 / -1' }}>
            <h3>待办伏笔回收看板</h3>
            {!board && !error && <small>正在读取伏笔…</small>}
            {board?.items.length === 0 && <small>暂无待回收伏笔。</small>}
            {board?.items.map((item) => {
              const span = board.latestChapter - item.chapterNum;
              return (
                <article key={item.id} className="routing-item">
                  <strong>{item.title}</strong>
                  <small>
                    第 {item.chapterNum} 章埋设 · 距今 {span} 章
                  </small>
                  {span >= 10 && (
                    <strong style={{ color: 'var(--status-pending, #a15c00)' }}>
                      超 10 章未回收
                    </strong>
                  )}
                  <p>{item.content}</p>
                  <button
                    type="button"
                    className="swiss-btn"
                    disabled={readOnly}
                    onClick={() => {
                      sessionStorage.setItem(
                        `foreshadowing:${scope.projectId}/${scope.branchId}`,
                        `请把第 ${item.chapterNum} 章埋设的伏笔「${item.title}」编入下一章，安排自然回收。\n埋设内容：${item.content}`,
                      );
                      window.location.hash = '#/overview';
                    }}
                  >
                    交给总导演编入下一章
                  </button>
                </article>
              );
            })}
          </section>
          <section className="channel-editor-card">
            <h3>分层原子记忆（Letta / A-MEM）</h3>
            <div className="channel-form-grid">
              <label className="channel-field">
                <span>记忆层级</span>
                <select
                  value={atomTier}
                  onChange={(e) => setAtomTier(e.target.value as 'core' | 'recall' | 'archival')}
                >
                  <option value="core">Core（常驻热工作区）</option>
                  <option value="recall">Recall（对话与情节回忆）</option>
                  <option value="archival">Archival（归档长篇设定）</option>
                </select>
              </label>
              <label className="channel-field">
                <span>标题</span>
                <input
                  value={atomTitle}
                  disabled={readOnly}
                  onChange={(e) => setAtomTitle(e.target.value)}
                  placeholder="例如：林越右手负伤"
                />
              </label>
              <label className="channel-field is-wide">
                <span>记忆内容</span>
                <textarea
                  rows={3}
                  value={atomContent}
                  disabled={readOnly}
                  onChange={(e) => setAtomContent(e.target.value)}
                />
              </label>
            </div>
            <button
              type="button"
              className="swiss-btn is-primary"
              disabled={readOnly}
              onClick={() => void saveAtom()}
            >
              写入原子记忆
            </button>
            <div className="channel-list">
              {atoms.map((a) => (
                <div key={a.id} className="routing-item">
                  <strong>
                    [{a.tier}] {a.title} · 第 {a.chapterNum} 章
                  </strong>
                  <p style={{ margin: 0, fontSize: 12.5 }}>{a.content}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="channel-editor-card">
            <h3>时序知识图谱（Graphiti + HippoRAG 多跳）</h3>
            <div className="channel-form-grid">
              <label className="channel-field">
                <span>主体</span>
                <input
                  value={edgeSrc}
                  disabled={readOnly}
                  onChange={(e) => setEdgeSrc(e.target.value)}
                  placeholder="林越"
                />
              </label>
              <label className="channel-field">
                <span>关系</span>
                <input
                  value={edgeRel}
                  disabled={readOnly}
                  onChange={(e) => setEdgeRel(e.target.value)}
                  placeholder="持有 / 结盟 / 负伤"
                />
              </label>
              <label className="channel-field">
                <span>客体</span>
                <input
                  value={edgeTgt}
                  disabled={readOnly}
                  onChange={(e) => setEdgeTgt(e.target.value)}
                  placeholder="玄铁匕首"
                />
              </label>
              <label className="channel-field">
                <span>生效起始章节</span>
                <input
                  type="number"
                  min={1}
                  value={edgeFrom}
                  disabled={readOnly}
                  onChange={(e) => setEdgeFrom(e.target.value)}
                />
              </label>
            </div>
            <div className="work-row">
              <button
                type="button"
                className="swiss-btn is-primary"
                disabled={readOnly}
                onClick={() => void saveEdge()}
              >
                添加时序边
              </button>
              <input
                type="number"
                min={1}
                value={chapterFilter}
                onChange={(e) => setChapterFilter(e.target.value)}
                placeholder="按第 N 章过滤有效状态"
                style={{ width: 170 }}
              />
            </div>

            <div className="channel-list">
              {edges.map((e) => (
                <div key={e.id} className="routing-item">
                  <div className="work-row" style={{ justifyContent: 'space-between' }}>
                    <strong>
                      {e.sourceEntity} —[{e.relation}]→ {e.targetEntity}
                    </strong>
                    <span className="watermark-pill">
                      第 {e.validFromChapter} 章 ~{' '}
                      {e.validToChapter ? `第 ${e.validToChapter} 章` : '持续有效'}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="channel-models-section">
              <h4>多跳伏笔联想检索（HippoRAG 2-hop）</h4>
              <div className="manual-model-row">
                <input
                  value={recallSeeds}
                  onChange={(e) => setRecallSeeds(e.target.value)}
                  placeholder="种子实体（如：林越, 断刃）"
                />
                <input
                  type="number"
                  min={1}
                  value={recallChapter}
                  onChange={(e) => setRecallChapter(e.target.value)}
                  style={{ width: 90 }}
                  title="查询章节时间点"
                />
                <button type="button" className="swiss-btn" onClick={() => void runRecall()}>
                  多跳检索
                </button>
              </div>
              {recalled && (
                <div className="channel-list">
                  {recalled.map((r) => (
                    <div key={r.id} className="routing-item">
                      <strong>
                        [{r.hop}-hop] {r.sourceEntity} → {r.relation} → {r.targetEntity}
                      </strong>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {tab === 'rag' && (
        <section className="channel-editor-card">
          <div className="channel-editor-head">
            <div>
              <h3>拖入式文档知识库（TXT / Markdown / DOCX）</h3>
              <p className="work-note">
                直接导入设定参考书、历史资料或旧稿，自动按段落边界切块并支持带原文偏移的混合检索。
              </p>
            </div>
            <label className="swiss-btn is-primary" style={{ cursor: 'pointer' }}>
              <span>{importing ? '解析切片中…' : '+ 导入本地文档'}</span>
              <input
                type="file"
                accept=".txt,.md,.markdown,.docx"
                disabled={importing || readOnly}
                onChange={(e) => void handleFileUpload(e)}
                style={{ display: 'none' }}
              />
            </label>
          </div>

          <div className="channel-list">
            {docs.map((d) => (
              <div key={d.id} className="routing-item">
                <div className="work-row" style={{ justifyContent: 'space-between' }}>
                  <strong>
                    {d.filename}（{d.format.toUpperCase()} · {d.chunkCount} 块 ·{' '}
                    {d.charCount.toLocaleString()} 字）
                  </strong>
                  <ConfirmButton
                    label="删除"
                    confirmLabel="确认"
                    danger
                    disabled={readOnly}
                    onConfirm={() => {
                      void workspace('rag.docDelete', { ...scope, id: d.id }).then(() =>
                        setDocs((prev) => prev.filter((x) => x.id !== d.id)),
                      );
                    }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="manual-model-row">
            <input
              value={ragQuery}
              onChange={(e) => setRagQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void runRagSearch();
              }}
              placeholder="输入关键词或剧情概念，在已导入文档中精准检索原文片段…"
            />
            <button
              type="button"
              className="swiss-btn is-primary"
              onClick={() => void runRagSearch()}
            >
              <Search size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>检索原文</span>
            </button>
          </div>

          {ragHits.length > 0 && (
            <div className="channel-list">
              {ragHits.map((hit) => (
                <div key={hit.chunkId} className="routing-item">
                  <div className="work-row" style={{ justifyContent: 'space-between' }}>
                    <strong>
                      {hit.filename} · 片段 #{hit.seq}
                    </strong>
                    <span className="watermark-pill">
                      相关度 {hit.score} · 偏移 {hit.charStart}-{hit.charEnd}
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: 12.5, whiteSpace: 'pre-wrap' }}>{hit.content}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'mcp' && (
        <section className="channel-editor-card">
          <h3>MCP 工具服务管理（stdio 本地命令 + Streamable HTTP / SSE 鉴权）</h3>
          <div className="channel-form-grid">
            <label className="channel-field">
              <span>服务名称</span>
              <input
                value={mcpName}
                disabled={readOnly}
                onChange={(e) => setMcpName(e.target.value)}
                placeholder="例如：本地文件系统 / 外部搜索 MCP"
              />
            </label>
            <label className="channel-field">
              <span>传输协议</span>
              <select
                value={mcpTransport}
                disabled={readOnly}
                onChange={(e) =>
                  setMcpTransport(e.target.value as 'stdio' | 'streamable_http' | 'sse')
                }
              >
                <option value="stdio">stdio（本地命令行 MCP）</option>
                <option value="streamable_http">Streamable HTTP（支持鉴权）</option>
                <option value="sse">SSE（远程事件流）</option>
              </select>
            </label>
            {mcpTransport === 'stdio' ? (
              <>
                <label className="channel-field">
                  <span>可执行命令</span>
                  <input
                    value={mcpCommand}
                    disabled={readOnly}
                    onChange={(e) => setMcpCommand(e.target.value)}
                    placeholder="npx / python / uvx"
                  />
                </label>
                <label className="channel-field">
                  <span>命令参数（空格分隔）</span>
                  <input
                    value={mcpArgs}
                    disabled={readOnly}
                    onChange={(e) => setMcpArgs(e.target.value)}
                    placeholder="-y @modelcontextprotocol/server-filesystem D:\books"
                  />
                </label>
              </>
            ) : (
              <>
                <label className="channel-field">
                  <span>服务 Endpoint URL</span>
                  <input
                    type="url"
                    value={mcpEndpoint}
                    disabled={readOnly}
                    onChange={(e) => setMcpEndpoint(e.target.value)}
                    placeholder="https://mcp.example.com/mcp"
                  />
                </label>
                <label className="channel-field">
                  <span>Authorization Header（可选）</span>
                  <input
                    type="password"
                    value={mcpAuthHeader}
                    disabled={readOnly}
                    onChange={(e) => setMcpAuthHeader(e.target.value)}
                    placeholder="Bearer sk-..."
                  />
                </label>
              </>
            )}
          </div>
          <button
            type="button"
            className="swiss-btn is-primary"
            disabled={readOnly}
            onClick={() => void saveMcpServer()}
          >
            保存 MCP 服务
          </button>

          <div className="channel-list">
            {servers.map((srv) => (
              <div key={srv.id} className="routing-item">
                <div className="work-row" style={{ justifyContent: 'space-between' }}>
                  <strong>
                    {srv.name} · [{srv.transport}]
                  </strong>
                  <div className="work-row">
                    <button
                      type="button"
                      className="swiss-btn"
                      onClick={() => void inspectServer(srv.id)}
                    >
                      探测工具列表
                    </button>
                    <ConfirmButton
                      label="删除"
                      confirmLabel="确认"
                      danger
                      disabled={readOnly}
                      onConfirm={() => {
                        void workspace('mcp.serverDelete', { ...scope, id: srv.id }).then(() =>
                          setServers((prev) => prev.filter((x) => x.id !== srv.id)),
                        );
                      }}
                    />
                  </div>
                </div>
                <small className="work-note">
                  {srv.transport === 'stdio'
                    ? `${srv.command} ${srv.args.join(' ')}`
                    : srv.endpoint}
                </small>
                {inspectedTools[srv.id] && (
                  <div className="agent-perm-chips">
                    {inspectedTools[srv.id].map((t) => (
                      <span key={t.name} className="theme-tag-chip" title={t.description}>
                        {t.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
