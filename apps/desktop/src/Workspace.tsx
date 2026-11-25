import { useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  Asset,
  Branch,
  Draft,
  Project,
  Revision,
} from '../../../packages/shared-types/desktop-workspace';
import { explain, session, workspace } from './workspace-api';
import { Approvals } from './Approvals';
import { BranchMedia } from './BranchMedia';
import { CreativeBlueprints } from './CreativeBlueprints';
import { StoryWorkspace } from './StoryWorkspace';
import { ResearchWorkspace } from './ResearchWorkspace';
import { SpatialHome } from './SpatialHome';
import { CommandCenter, CommandOverview } from './CommandCenter';
import { Backups } from './Backups';
import { SettingsCenter } from './SettingsCenter';
import { MemoryCenter, ProtectedVersions } from './MemoryCenter';
import { CreativeAdvisor } from './CreativeAdvisor';
import { StyleLayerOverview, StyleProfile } from './StyleProfile';
import { Outcomes } from './Outcomes';
import { OnboardingGuide } from './OnboardingGuide';
import { AgentCenter } from './AgentCenter';
import { ExtensionCenter } from './ExtensionCenter';
import {
  exportManuscript,
  exportResearch,
  exportStoryBible,
  downloadMarkdown,
  fileStem,
} from './workspace-export';
import {
  linkedTab,
  navigationLabel,
  type RecordTarget,
  type WorkspacePage,
} from './workspace-navigation';

export function Workspace({
  page,
  target: requestedTarget,
  proposalId,
  workflowId,
}: {
  page: WorkspacePage;
  target?: RecordTarget;
  proposalId?: string;
  workflowId?: string;
}) {
  const visible = page !== 'overview';
  const [active, setActive] = useState(false);
  const root = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [project, setProject] = useState<Project>();
  const [branch, setBranch] = useState<Branch>();
  const [draft, setDraft] = useState<Draft>({ version: 0, content: '' });
  const [content, setContent] = useState('');
  const [history, setHistory] = useState<Revision[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [comparison, setComparison] = useState<Draft>();
  const [projectTab, setTab] = useState<
    'draft' | 'history' | 'assets' | 'approvals' | 'blueprints' | 'story' | 'research'
  >('draft');
  const tab = page === 'overview' || page === 'projects' ? projectTab : linkedTab[page];
  const writing = page === 'writing';
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const running = useRef(false);
  const retries = useRef(new Map<string, string>());
  const attempted = useRef(false);
  const dirty = content !== draft.content;
  const canWrite = busy || !active;
  const archived = project?.archived === true;
  const scope = project && branch ? { projectId: project.id, branchId: branch.id } : undefined;

  useEffect(() => {
    return () => {
      const context = audio.current;
      audio.current = null;
      if (context) void context.close().catch(() => {});
    };
  }, []);

  function toggleSound(enabled: boolean) {
    setSoundEnabled(enabled);
    if (enabled) return;
    const context = audio.current;
    audio.current = null;
    if (context) void context.close().catch(() => {});
  }

  function prepareSaveSound() {
    if (!soundEnabled) return;
    try {
      audio.current ??= new AudioContext();
      void audio.current.resume().catch(() => {});
    } catch {
      // Unavailable audio never prevents saving.
    }
  }

  function playSaveSound(success: boolean) {
    const context = audio.current;
    if (context?.state !== 'running') return;
    try {
      const tone = context.createOscillator();
      const gain = context.createGain();
      const start = context.currentTime;
      tone.frequency.value = success ? 660 : 330;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.045, start + 0.012);
      gain.gain.linearRampToValueAtTime(0, start + 0.12);
      tone.connect(gain).connect(context.destination);
      tone.onended = () => {
        tone.disconnect();
        gain.disconnect();
      };
      tone.start(start);
      tone.stop(start + 0.12);
    } catch {
      // Audio does not affect the result of the write.
    }
  }

  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (error) {
      if (
        error === 'SESSION_REJECTED' ||
        error === 'SESSION_REQUIRED' ||
        error === 'IDENTITY_UNAVAILABLE'
      )
        setActive(false);
      setError(explain(error));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function mutate<T>(intent: object, send: (commandId: string) => Promise<T>) {
    const key = JSON.stringify(intent);
    const id = retries.current.get(key) ?? crypto.randomUUID();
    retries.current.set(key, id);
    return send(id).then((value) => {
      retries.current.delete(key);
      return value;
    });
  }

  async function connect() {
    await session('begin');
    setActive(true);
    const list = await workspace('project.list', {});
    setProjects(list);
    // Auto-select the first active project so the force graph and all 19 workbenches are immediately live
    const initial = list.find((item) => !item.archived) ?? list[0];
    if (initial) {
      await enter(initial);
    }
  }

  useEffect(() => {
    if (attempted.current) return;
    attempted.current = true;
    void run(connect);
  }, []);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(
      () => {
        if (running.current) return;
        void session('renew').catch((error: unknown) => {
          setActive(false);
          setError(explain(error));
        });
      },
      5 * 60 * 1000,
    );
    return () => window.clearInterval(timer);
  }, [active]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!dirty && !root.current?.querySelector('[data-unsaved-work]')) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  async function enter(nextProject: Project, requested?: string) {
    const items = await workspace('branch.list', { projectId: nextProject.id });
    const nextBranch = requested ? items.find((item) => item.id === requested) : items[0];
    if (!nextBranch) throw 'NOT_FOUND';
    await select(nextProject, nextBranch);
    setBranches(items);
  }

  async function select(nextProject: Project, nextBranch: Branch) {
    const next = { projectId: nextProject.id, branchId: nextBranch.id };
    const value = await workspace('draft.current', next);
    setProject(nextProject);
    setBranch(nextBranch);
    setDraft(value);
    setContent(value.content);
    setComparison(undefined);
    setConflict(false);
    setTab('draft');
  }

  async function writeDraft(op: 'draft.save' | 'draft.snapshot' | 'draft.restore', source?: Draft) {
    if (!scope) return;
    const args = { ...scope, expected: draft.version };
    try {
      const receipt = await mutate(
        [op, args, op === 'draft.save' ? content : source?.version],
        (commandId) => {
          const request = { ...args, commandId };
          if (op === 'draft.save') return workspace(op, { ...request, content });
          if (op === 'draft.restore' && source)
            return workspace(op, { ...request, source: source.version });
          return workspace('draft.snapshot', request);
        },
      );
      const saved = source?.content ?? content;
      setDraft({ version: receipt.version, content: saved });
      setContent(saved);
      setConflict(false);
      setNotice(`已保存为版本 ${receipt.version}`);
      if (op === 'draft.save') playSaveSound(true);
      if (tab === 'history')
        setHistory(await workspace('draft.history', { ...scope, before: Number.MAX_SAFE_INTEGER }));
    } catch (error) {
      if (op === 'draft.save') playSaveSound(false);
      if (error === 'CONFLICT') setConflict(true);
      throw error;
    }
  }

  async function exportDraft() {
    if (!scope || !draft.version) return;
    const saved = await workspace('draft.read', { ...scope, source: draft.version });
    const stem = fileStem(project?.name ?? 'NovelOS');
    downloadMarkdown(`${stem}-${scope.branchId.slice(0, 8)}-v${saved.version}.md`, [saved.content]);
    setNotice(`已发起版本 ${saved.version} 的 Markdown 下载。`);
  }

  const scopeMismatch =
    requestedTarget?.projectId !== undefined &&
    (requestedTarget.projectId !== project?.id || requestedTarget.branchId !== branch?.id);
  const target = scopeMismatch ? undefined : requestedTarget;

  const allowLeave = () =>
    (!dirty && !root.current?.querySelector('[data-unsaved-work]')) ||
    window.confirm('放弃当前分支尚未保存的编辑？');

  return (
    <section
      ref={root}
      className={`content creative-workspace${writing ? ' creative-workspace-wide' : ''}`}
      aria-labelledby="workspace-title"
    >
      <header className={visible ? 'workspace-header-bar' : 'spatial-session-strip'}>
        {visible ? (
          <div className="workspace-title-group">
            <h1 id="workspace-title">{navigationLabel(page)}</h1>
            {active && project && (
              <span className="workbench-pill ok">
                {project.name}
                {branch ? ` / ${branch.name}` : ''}
                {archived ? ' · 只读' : ''}
              </span>
            )}
          </div>
        ) : (
          <h1 id="workspace-title" className="sr-only">
            {(active && project?.name) || 'NovelOS 空间总览'}
          </h1>
        )}
        <div className="workspace-header-meta">
          <span className={`workbench-pill${active ? ' ok' : ''}`} role="status">
            {busy ? '正在同步…' : notice || (active ? '作者会话已连接' : '会话未连接')}
          </span>
          {active ? (
            <button
              disabled={busy}
              onClick={() => {
                if (!allowLeave()) return;
                void run(async () => {
                  await session('logout');
                  setActive(false);
                });
              }}
            >
              断开会话
            </button>
          ) : (
            <button disabled={busy} onClick={() => void run(connect)}>
              连接作者会话
            </button>
          )}
        </div>
      </header>
      {error && <p role="alert">{error}</p>}
      {active && scopeMismatch && (
        <p role="status">此链接属于其他作品或分支。请先切换到对应范围。</p>
      )}
      <SpatialHome
        key={active ? `${project?.id ?? ''}:${branch?.id ?? ''}` : 'disconnected'}
        visible={!visible}
        active={active}
        scopeLabel={
          active && project ? [project.name, branch?.name].filter(Boolean).join(' / ') : undefined
        }
        projects={active ? projects : []}
        branches={active && project ? branches : []}
        projectId={active ? project?.id : undefined}
        branchId={active ? branch?.id : undefined}
        busy={canWrite}
        onProject={(item) => {
          if (item.id !== project?.id && allowLeave()) void run(() => enter(item));
        }}
        onBranch={(item) => {
          if (project && item.id !== branch?.id && allowLeave())
            void run(() => select(project, item));
        }}
      />
      {active && page === 'backups' && (
        <Backups
          canRestore={!project}
          onRestore={() => {
            retries.current.clear();
            setActive(false);
            setProjects([]);
            setNotice('已切换到恢复后的作品库。请重新连接作者会话。');
          }}
        />
      )}
      {active && page === 'settings' && (
        <SettingsCenter
          projectId={project?.id}
          projectName={project?.name}
          archived={archived}
          onRestore={() => {
            retries.current.clear();
            setActive(false);
            setProjects([]);
            setNotice('已切换到恢复后的作品库。请重新连接作者会话。');
          }}
        />
      )}
      {active && page === 'command' && (
        <CommandOverview
          busy={busy}
          onOpen={(projectId, branchId, approvals) => {
            const item = projects.find((candidate) => candidate.id === projectId);
            if (!item || !allowLeave()) return;
            void run(async () => {
              if (project?.id !== projectId || branch?.id !== branchId) await enter(item, branchId);
              if (approvals) window.location.hash = '#/approvals';
              else
                requestAnimationFrame(() =>
                  document.getElementById('branch-command')?.scrollIntoView({ block: 'start' }),
                );
            });
          }}
        />
      )}
      <div
        className="workspace-body-stack"
        hidden={!visible || page === 'backups' || page === 'settings'}
      >
        {!active ? null : !project ? (
          <section className="glass-surface-card" aria-label="选择或创建作品">
            <div className="work-row">
              <h2>
                {page === 'projects'
                  ? '作品库'
                  : `进入「${navigationLabel(page)}」前，请先选择或创建作品`}
              </h2>
            </div>
            <NameForm
              label="新作品名称"
              button="创建作品"
              disabled={canWrite}
              onSave={(name) =>
                run(async () => {
                  const receipt = await mutate(['project.create', name], (commandId) =>
                    workspace('project.create', { commandId, name }),
                  );
                  const list = await workspace('project.list', {});
                  setProjects(list);
                  const created = list.find((item) => item.id === receipt.project_id);
                  if (created) await enter(created);
                })
              }
            />
            {projects.length === 0 && active && !busy && (
              <OnboardingGuide hasProject={false} projectSelected={false} />
            )}
            <ul className="work-list">
              {projects.map((item) => (
                <li key={item.id}>
                  <button disabled={canWrite} onClick={() => void run(() => enter(item))}>
                    {item.name}
                  </button>
                  <span className="workbench-pill">元数据 v{item.version}</span>
                  {item.archived && <span className="workbench-pill warn">已归档</span>}
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <>
            <div className="workspace-scope-bar">
              <label className="work-row">
                <span className="work-note">作品</span>
                <select
                  disabled={canWrite}
                  value={project.id}
                  onChange={(event) => {
                    const next = projects.find((item) => item.id === event.target.value);
                    if (next && next.id !== project.id && allowLeave()) void run(() => enter(next));
                  }}
                >
                  {projects.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.name}
                      {item.archived ? '（已归档）' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label className="work-row">
                <span className="work-note">分支</span>
                <select
                  disabled={canWrite}
                  value={branch?.id ?? ''}
                  onChange={(event) => {
                    const next = branches.find((item) => item.id === event.target.value);
                    if (next && allowLeave()) void run(() => select(project, next));
                  }}
                >
                  {branches.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                disabled={busy}
                onClick={() => {
                  if (allowLeave()) {
                    setProject(undefined);
                    setBranch(undefined);
                    setContent('');
                    setDraft({ version: 0, content: '' });
                  }
                }}
              >
                全部作品
              </button>
              <details className="workspace-manage-details">
                <summary>管理作品与分支</summary>
                <div className="workspace-manage-body">
                  <button
                    disabled={canWrite || dirty}
                    onClick={() => {
                      const op = archived ? 'project.unarchive' : 'project.archive';
                      if (
                        !window.confirm(
                          archived ? '恢复此作品的编辑权限？' : '归档此作品？所有分支将变为只读。',
                        )
                      )
                        return;
                      void run(async () => {
                        const args = {
                          projectId: project.id,
                          expected: project.version,
                          confirmed: true as const,
                        };
                        await mutate([op, args], (commandId) =>
                          workspace(op, { ...args, commandId }),
                        );
                        const list = await workspace('project.list', {});
                        const current = list.find((item) => item.id === project.id);
                        setProjects(list);
                        if (current) setProject(current);
                      });
                    }}
                  >
                    {archived ? '恢复作品编辑' : '归档作品'}
                  </button>
                  <NameForm
                    key={project.id}
                    label="作品名称"
                    button="更新作品名称"
                    initial={project.name}
                    disabled={canWrite || archived}
                    onSave={(name) =>
                      run(async () => {
                        const args = { projectId: project.id, expected: project.version, name };
                        await mutate(['project.rename', args], (commandId) =>
                          workspace('project.rename', { ...args, commandId }),
                        );
                        const list = await workspace('project.list', {});
                        setProjects(list);
                        setProject(list.find((item) => item.id === project.id) ?? project);
                      })
                    }
                  />
                  <NameForm
                    label="新分支名称"
                    button="创建空分支"
                    disabled={canWrite || archived}
                    onSave={(name) =>
                      run(async () => {
                        const args = { projectId: project.id, expected: project.version, name };
                        await mutate(['branch.create', args], (commandId) =>
                          workspace('branch.create', { ...args, commandId }),
                        );
                        setBranches(await workspace('branch.list', { projectId: project.id }));
                      })
                    }
                  />
                  {branch && (
                    <NameForm
                      key={branch.id}
                      label="分支名称"
                      button="更新分支名称"
                      initial={branch.name}
                      disabled={canWrite || archived}
                      onSave={(name) =>
                        run(async () => {
                          const args = {
                            projectId: project.id,
                            branchId: branch.id,
                            expected: branch.version,
                            name,
                          };
                          await mutate(['branch.rename', args], (commandId) =>
                            workspace('branch.rename', { ...args, commandId }),
                          );
                          const items = await workspace('branch.list', { projectId: project.id });
                          setBranches(items);
                          setBranch(items.find((item) => item.id === branch.id) ?? branch);
                        })
                      }
                    />
                  )}
                </div>
              </details>
            </div>
            {archived && <p role="status">作品已归档 · 只读</p>}
            <nav className="work-row" aria-label="作品视图" hidden={page !== 'projects'}>
              <button aria-pressed={tab === 'draft'} onClick={() => setTab('draft')}>
                草稿
              </button>
              <button
                aria-pressed={tab === 'history'}
                disabled={canWrite || !scope}
                onClick={() =>
                  void run(async () => {
                    if (!scope) return;
                    setHistory(
                      await workspace('draft.history', {
                        ...scope,
                        before: Number.MAX_SAFE_INTEGER,
                      }),
                    );
                    setComparison(undefined);
                    setTab('history');
                  })
                }
              >
                版本历史
              </button>
              <button
                aria-pressed={tab === 'assets'}
                disabled={canWrite || !scope}
                onClick={() =>
                  void run(async () => {
                    if (!scope) return;
                    setAssets(await workspace('asset.list', scope));
                    setTab('assets');
                  })
                }
              >
                素材
              </button>
              <button aria-pressed={tab === 'approvals'} onClick={() => setTab('approvals')}>
                审批中心
              </button>
              <button aria-pressed={tab === 'blueprints'} onClick={() => setTab('blueprints')}>
                创意蓝图
              </button>
              <button aria-pressed={tab === 'research'} onClick={() => setTab('research')}>
                研究资料
              </button>
              <button aria-pressed={tab === 'story'} onClick={() => setTab('story')}>
                故事档案
              </button>
            </nav>
            {tab === 'draft' && (
              <div className="work-editor">
                <label htmlFor="ordinary-draft">
                  普通草稿 · {dirty ? '有未保存编辑' : `版本 ${draft.version}`}
                </label>
                <textarea
                  id="ordinary-draft"
                  value={content}
                  disabled={busy}
                  readOnly={archived}
                  onChange={(event) => setContent(event.target.value)}
                />
                <div className="work-row">
                  <button
                    disabled={canWrite || archived || !dirty || conflict}
                    onClick={() => {
                      prepareSaveSound();
                      void run(() => writeDraft('draft.save'));
                    }}
                  >
                    保存草稿
                  </button>
                  <button
                    disabled={canWrite || archived || dirty || !draft.version || conflict}
                    onClick={() => void run(() => writeDraft('draft.snapshot'))}
                  >
                    创建快照
                  </button>
                  <button
                    disabled={canWrite || dirty || !draft.version}
                    onClick={() => void run(exportDraft)}
                  >
                    导出已保存版本
                  </button>
                  <label>
                    <input
                      type="checkbox"
                      checked={soundEnabled}
                      onChange={(event) => toggleSound(event.currentTarget.checked)}
                    />
                    草稿保存提示音
                  </label>
                  {conflict && (
                    <button
                      disabled={canWrite}
                      onClick={() =>
                        void run(async () => {
                          if (!scope) return;
                          const latest = await workspace('draft.current', scope);
                          setComparison(latest);
                          setNotice('已读取磁盘版本；不会修改编辑区。');
                        })
                      }
                    >
                      查看磁盘版本
                    </button>
                  )}
                  {conflict && comparison && (
                    <button
                      disabled={canWrite}
                      onClick={() => {
                        if (
                          window.confirm('保留当前编辑，改用已查看的磁盘版本作为下一次保存的基准？')
                        ) {
                          setDraft(comparison);
                          setComparison(undefined);
                          setConflict(false);
                        }
                      }}
                    >
                      采用磁盘版本为基准
                    </button>
                  )}
                </div>
                {conflict && comparison && <pre aria-label="磁盘草稿">{comparison.content}</pre>}
              </div>
            )}
            {tab === 'history' && (
              <section aria-label="版本历史">
                {!history.length && <p>尚无普通草稿版本。</p>}
                <ul className="work-list">
                  {history.map((entry) => (
                    <li key={entry.version}>
                      <button
                        disabled={canWrite}
                        onClick={() =>
                          void run(async () => {
                            if (scope)
                              setComparison(
                                await workspace('draft.read', { ...scope, source: entry.version }),
                              );
                          })
                        }
                      >
                        对比版本 {entry.version}
                      </button>
                      <time dateTime={entry.created_at}>
                        {new Date(entry.created_at).toLocaleString()}
                      </time>
                    </li>
                  ))}
                </ul>
                {history.length >= 50 && (
                  <button
                    disabled={canWrite}
                    onClick={() =>
                      void run(async () => {
                        if (scope)
                          setHistory([
                            ...history,
                            ...(await workspace('draft.history', {
                              ...scope,
                              before: history.at(-1)!.version,
                            })),
                          ]);
                      })
                    }
                  >
                    更早版本
                  </button>
                )}
                {comparison && (
                  <>
                    <Diff older={comparison} current={draft} />
                    <button
                      disabled={
                        canWrite || archived || dirty || comparison.version >= draft.version
                      }
                      onClick={() => {
                        if (window.confirm(`以版本 ${comparison.version} 的正文创建新版本？`))
                          void run(() => writeDraft('draft.restore', comparison));
                      }}
                    >
                      恢复为新版本
                    </button>
                  </>
                )}
              </section>
            )}
            {tab === 'assets' && scope && visible && (
              <BranchMedia key={scope.branchId} scope={scope} items={assets} readOnly={archived} />
            )}
            {scope && (
              <div key={scope.branchId}>
                {page === 'command' && (
                  <CommandCenter scope={scope} readOnly={archived} workflowId={workflowId} />
                )}
                {page === 'memory' && <MemoryCenter scope={scope} readOnly={archived} />}
                {page === 'advisor' && <CreativeAdvisor scope={scope} />}
                {page === 'agents' && (
                  <AgentCenter
                    key={workflowId ?? 'agents'}
                    {...scope}
                    readOnly={archived}
                    workflowId={workflowId}
                  />
                )}
                {page === 'extensions' && <ExtensionCenter scope={scope} readOnly={archived} />}
                {page === 'outcomes' && (
                  <Outcomes scope={scope} title={project.name} readOnly={archived} />
                )}
                <WorkspacePane active={page === 'style'}>
                  <h2>风格档案</h2>
                  <StyleLayerOverview />
                  <StyleProfile {...scope} layer="author" readOnly={archived} />
                  <StyleProfile {...scope} layer="project" readOnly={archived} />
                </WorkspacePane>
                <WorkspacePane active={visible && tab === 'approvals'}>
                  <Approvals scope={scope} readOnly={archived} proposalId={proposalId} />
                </WorkspacePane>
                <WorkspacePane active={visible && tab === 'blueprints'}>
                  <CreativeBlueprints scope={scope} readOnly={archived} />
                </WorkspacePane>
                <WorkspacePane
                  active={
                    visible &&
                    tab === 'story' &&
                    !writing &&
                    (page === 'world' || page === 'projects')
                  }
                >
                  {page === 'world' && (
                    <details className="story-history">
                      <summary>核心正史</summary>
                      <ProtectedVersions scope={scope} readOnly={archived} target="canon" />
                    </details>
                  )}
                  <button
                    disabled={canWrite}
                    onClick={() =>
                      void run(async () => {
                        const count = await exportStoryBible(scope, project.name);
                        setNotice(
                          count
                            ? `已发起 ${count} 份故事档案的 Markdown 下载。`
                            : '当前分支没有故事档案。',
                        );
                      })
                    }
                  >
                    导出故事设定集（Markdown）
                  </button>
                  <StoryWorkspace
                    scope={scope}
                    readOnly={archived}
                    target={page === 'world' ? target : undefined}
                  />
                </WorkspacePane>
                <WorkspacePane active={page === 'characters'}>
                  <StoryWorkspace
                    scope={scope}
                    readOnly={archived}
                    allowedKinds={['character', 'character_relationship']}
                    heading="人物工作室"
                    target={page === 'characters' ? target : undefined}
                  />
                </WorkspacePane>
                <WorkspacePane active={page === 'plot'}>
                  <StoryWorkspace
                    scope={scope}
                    readOnly={archived}
                    allowedKinds={['story_arc', 'story_fact', 'foreshadowing']}
                    heading="剧情工作室"
                    target={page === 'plot' ? target : undefined}
                  />
                </WorkspacePane>
                <WorkspacePane active={page === 'timeline'}>
                  <StoryWorkspace
                    scope={scope}
                    readOnly={archived}
                    allowedKinds={['narrative_event']}
                    heading="时间线"
                    target={page === 'timeline' ? target : undefined}
                  />
                </WorkspacePane>
                <WorkspacePane active={visible && writing}>
                  <button
                    disabled={canWrite}
                    onClick={() =>
                      void run(async () => {
                        const count = await exportManuscript(scope, project.name);
                        setNotice(
                          count
                            ? `已发起 ${count} 章已保存正文的 Markdown 下载。`
                            : '当前分支没有已保存的正文。',
                        );
                      })
                    }
                  >
                    导出已保存正文（Markdown）
                  </button>
                  <StoryWorkspace
                    scope={scope}
                    readOnly={archived}
                    chaptersOnly
                    target={writing ? target : undefined}
                    workflowId={writing ? workflowId : undefined}
                  />
                </WorkspacePane>
                <WorkspacePane active={visible && tab === 'research'}>
                  <button
                    disabled={canWrite}
                    onClick={() =>
                      void run(async () => {
                        const count = await exportResearch(scope, project.name);
                        setNotice(
                          count
                            ? `已发起 ${count} 条研究资料的 Markdown 下载。`
                            : '当前分支没有研究资料。',
                        );
                      })
                    }
                  >
                    导出研究资料（Markdown）
                  </button>
                  <ResearchWorkspace
                    scope={scope}
                    readOnly={archived}
                    target={page === 'research' ? target : undefined}
                  />
                </WorkspacePane>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function WorkspacePane({ active, children }: { active: boolean; children: ReactNode }) {
  const [opened, setOpened] = useState(active);
  useEffect(() => {
    if (active) setOpened(true);
  }, [active]);
  return <div hidden={!active}>{(active || opened) && children}</div>;
}

function NameForm({
  label,
  button,
  initial = '',
  disabled,
  onSave,
}: {
  label: string;
  button: string;
  initial?: string;
  disabled: boolean;
  onSave: (name: string) => Promise<void>;
}) {
  return (
    <form
      className="work-row"
      onSubmit={(event) => {
        event.preventDefault();
        const name = new FormData(event.currentTarget).get('name');
        if (typeof name === 'string' && name.trim()) void onSave(name.trim());
      }}
    >
      <label>
        {label}{' '}
        <input name="name" required maxLength={120} defaultValue={initial} disabled={disabled} />
      </label>
      <button disabled={disabled}>{button}</button>
    </form>
  );
}

function Diff({ older, current }: { older: Draft; current: Draft }) {
  const a = Array.from(older.content),
    b = Array.from(current.content);
  let head = 0,
    tail = 0;
  while (head < Math.min(a.length, b.length) && a[head] === b[head]) head++;
  while (tail < Math.min(a.length, b.length) - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  const render = (value: string[]) => (
    <pre>
      {value.slice(0, head).join('')}
      <mark>{value.slice(head, value.length - tail).join('')}</mark>
      {value.slice(value.length - tail).join('')}
    </pre>
  );
  return (
    <div className="work-diff">
      <div>
        <h3>历史 · {older.version}</h3>
        {render(a)}
      </div>
      <div>
        <h3>当前已保存 · {current.version}</h3>
        {render(b)}
      </div>
    </div>
  );
}
