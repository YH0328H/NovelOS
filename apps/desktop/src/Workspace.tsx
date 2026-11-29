import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  Asset,
  Branch,
  CommandBranchOverview,
  Draft,
  Project,
  Revision,
} from '../../../packages/shared-types/desktop-workspace';
import type { KernelHealth } from './App';
import { approvedBrandLogo } from './brand-asset';
import brandManifest from './brand-assets.json';
import { CommandPalette } from './CommandPalette';
import { BrandLedgerMark } from './NarrativeIcons';
import { GO_SHORTCUTS, isEditableTarget, isImeComposing } from './ui/commands';
import { GoalBar } from './ui/GoalBar';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  GitBranch,
  MessageSquareLock,
  PanelLeftClose,
  PanelLeftOpen,
  RouteIcon,
  Search,
} from './ui/icons';
import { InlineConfirmation, RewindOverlay, type PendingConfirmation } from './ui/RewindOverlay';
import { ShortcutCheatsheet } from './ui/ShortcutCheatsheet';
import { SideChat } from './ui/SideChat';

const Approvals = lazy(() => import('./Approvals').then((m) => ({ default: m.Approvals })));
const AgentCenter = lazy(() => import('./AgentCenter').then((m) => ({ default: m.AgentCenter })));
const Backups = lazy(() => import('./Backups').then((m) => ({ default: m.Backups })));
const BranchMedia = lazy(() => import('./BranchMedia').then((m) => ({ default: m.BranchMedia })));
const CommandCenter = lazy(() =>
  import('./CommandCenter').then((m) => ({ default: m.CommandCenter })),
);
const CommandOverview = lazy(() =>
  import('./CommandCenter').then((m) => ({ default: m.CommandOverview })),
);
const CreativeAdvisor = lazy(() =>
  import('./CreativeAdvisor').then((m) => ({ default: m.CreativeAdvisor })),
);
const CreativeBlueprints = lazy(() =>
  import('./CreativeBlueprints').then((m) => ({ default: m.CreativeBlueprints })),
);
const ExtensionCenter = lazy(() =>
  import('./ExtensionCenter').then((m) => ({ default: m.ExtensionCenter })),
);
const MemoryCenter = lazy(() =>
  import('./MemoryCenter').then((m) => ({ default: m.MemoryCenter })),
);
const ProtectedVersions = lazy(() =>
  import('./MemoryCenter').then((m) => ({ default: m.ProtectedVersions })),
);
const OnboardingGuide = lazy(() =>
  import('./OnboardingGuide').then((m) => ({ default: m.OnboardingGuide })),
);
const Outcomes = lazy(() => import('./Outcomes').then((m) => ({ default: m.Outcomes })));
const ResearchWorkspace = lazy(() =>
  import('./ResearchWorkspace').then((m) => ({ default: m.ResearchWorkspace })),
);
const SettingsCenter = lazy(() =>
  import('./SettingsCenter').then((m) => ({ default: m.SettingsCenter })),
);
const SpatialHome = lazy(() => import('./SpatialHome').then((m) => ({ default: m.SpatialHome })));
const StoryWorkspace = lazy(() =>
  import('./StoryWorkspace').then((m) => ({ default: m.StoryWorkspace })),
);
const StyleLayerOverview = lazy(() =>
  import('./StyleProfile').then((m) => ({ default: m.StyleLayerOverview })),
);
const StyleProfile = lazy(() =>
  import('./StyleProfile').then((m) => ({ default: m.StyleProfile })),
);
const AgentChatWorkbench = lazy(() =>
  import('./ui/AgentChatWorkbench').then((m) => ({ default: m.AgentChatWorkbench })),
);
const MemoryKnowledgeHub = lazy(() =>
  import('./ui/MemoryKnowledgeHub').then((m) => ({ default: m.MemoryKnowledgeHub })),
);
const BraindumpBoard = lazy(() =>
  import('./ui/BraindumpBoard').then((m) => ({ default: m.BraindumpBoard })),
);
const SwimlaneTimeline = lazy(() =>
  import('./ui/SwimlaneTimeline').then((m) => ({ default: m.SwimlaneTimeline })),
);
const CoworkSkillHub = lazy(() =>
  import('./ui/CoworkSkillHub').then((m) => ({ default: m.CoworkSkillHub })),
);
const DirectorHomeChat = lazy(() =>
  import('./ui/DirectorHomeChat').then((m) => ({ default: m.DirectorHomeChat })),
);
import {
  applySkin,
  COCKPIT_MODES,
  cycleSkin,
  nextCockpitMode,
  readStoredSkin,
  setSkinPreference,
  subscribeThemeStorage,
  type CockpitMode,
  type SkinId,
} from './ui/theme';
import { explain, session, workspace } from './workspace-api';
import {
  downloadMarkdown,
  exportManuscript,
  exportResearch,
  exportStoryBible,
  fileStem,
} from './workspace-export';
import {
  linkedTab,
  navigationGroupFor,
  navigationGroups,
  navigationLabel,
  type RecordTarget,
  type WorkspacePage,
} from './workspace-navigation';

const brandLogo = approvedBrandLogo(brandManifest);

function routeToMode(page: WorkspacePage): CockpitMode {
  if (page === 'writing' || page === 'studio' || page === 'outcomes') return 'write';
  if (page === 'approvals' || page === 'command' || page === 'agents') return 'review';
  return 'plan';
}

export function Workspace({
  page,
  pageTitle,
  kernelHealth,
  target: requestedTarget,
  proposalId,
  workflowId,
}: {
  page: WorkspacePage;
  pageTitle: string;
  kernelHealth: KernelHealth;
  target?: RecordTarget;
  proposalId?: string;
  workflowId?: string;
}) {
  const visible = page !== 'overview';
  const activeGroup = navigationGroupFor(page);

  // Cockpit Chrome State
  const [logoFailed, setLogoFailed] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [systemExpanded, setSystemExpanded] = useState(true);
  const [agentView, setAgentView] = useState<'chat' | 'batch'>('chat');
  const [overviewMode, setOverviewMode] = useState<'director' | 'spatial'>('director');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [sideChatOpen, setSideChatOpen] = useState(false);
  const [sideChatRevision, setSideChatRevision] = useState(0);
  const [confirmation, setConfirmation] = useState<PendingConfirmation>();
  const confirmAction = (message: string, action: () => void) =>
    setConfirmation({ message, action });
  const [rewindOpen, setRewindOpen] = useState(false);
  const [skin, setSkin] = useState<SkinId>(() => readStoredSkin());
  const [mode, setMode] = useState<CockpitMode>(() => routeToMode(page));
  const [telemetryRows, setTelemetryRows] = useState<CommandBranchOverview[]>([]);

  // Workspace Data & Session State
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
  const goPendingRef = useRef(false);
  const goTimerRef = useRef<number>(0);

  const dirty = content !== draft.content;
  const canWrite = busy || !active;
  const archived = project?.archived === true;
  const scope = project && branch ? { projectId: project.id, branchId: branch.id } : undefined;
  const scopeLabel =
    active && project ? [project.name, branch?.name].filter(Boolean).join(' / ') : undefined;
  const isNonPrimaryBranch = Boolean(
    branch && branches.length > 1 && branches[0] && branches[0].id !== branch.id,
  );
  const branchTelemetry = telemetryRows.find(
    (item) => item.projectId === project?.id && item.branchId === branch?.id,
  );

  // Sync skin + storage listeners
  useEffect(() => {
    applySkin(skin);
    return subscribeThemeStorage(setSkin);
  }, [skin]);

  // Sync mode indicator with route changes
  useEffect(() => {
    setMode(routeToMode(page));
    if (activeGroup.collapsible) setSystemExpanded(true);
  }, [page, activeGroup.collapsible]);

  // Sync native window title
  useEffect(() => {
    document.title = project
      ? `${project.name}${branch ? ` · ${branch.name}` : ''} — NovelOS`
      : 'NovelOS Cockpit';
  }, [project, branch]);

  // Periodic lightweight Cockpit telemetry for GoalBar & SideChat pulse
  useEffect(() => {
    if (!active) {
      setTelemetryRows([]);
      return;
    }
    let closed = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const rows = await workspace('runtime.overview', {});
        if (!closed) setTelemetryRows(rows);
      } catch {
        // Non-fatal telemetry failure; keep previous counts.
      } finally {
        if (!closed) timer = window.setTimeout(() => void poll(), 8000);
      }
    };
    void poll();
    return () => {
      closed = true;
      window.clearTimeout(timer);
    };
  }, [active]);

  const handleSelectSkin = useCallback((next: SkinId) => {
    setSkinPreference(next);
    setSkin(next);
  }, []);

  const handleCycleSkin = useCallback(() => {
    setSkin((current) => {
      const next = cycleSkin(current);
      setSkinPreference(next);
      return next;
    });
  }, []);

  const handleCycleMode = useCallback(() => {
    setMode((current) => {
      const next = nextCockpitMode(current);
      const targetDef = COCKPIT_MODES.find((item) => item.id === next);
      if (targetDef) {
        window.location.hash = `#/${targetDef.defaultRoute}`;
      }
      return next;
    });
  }, []);

  // Unified Cockpit Keyboard Engine (with Windows Chinese IME guard)
  useEffect(() => {
    const clearGo = () => {
      goPendingRef.current = false;
      if (goTimerRef.current) {
        window.clearTimeout(goTimerRef.current);
        goTimerRef.current = 0;
      }
    };

    const onGlobalKey = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;

      // Ctrl/Cmd + K: Global Command Palette
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        clearGo();
        setShortcutsOpen(false);
        setRewindOpen(false);
        setPaletteOpen((current) => !current);
        return;
      }

      // Ctrl/Cmd + Shift + L: Toggle SideChat auxiliary drawer
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === 'l'
      ) {
        event.preventDefault();
        setSideChatOpen((current) => !current);
        return;
      }

      // Alt + R: Open RewindOverlay time-travel checkpoints (safe, not on IME blacklist)
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'r') {
        event.preventDefault();
        setPaletteOpen(false);
        setShortcutsOpen(false);
        setRewindOpen((current) => !current);
        return;
      }

      // Shift + Tab: Cycle Plan / Write / Review mode outside editable inputs
      if (
        event.shiftKey &&
        event.key === 'Tab' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isEditableTarget(event.target)
      ) {
        event.preventDefault();
        handleCycleMode();
        return;
      }

      if (isEditableTarget(event.target) || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      if (event.key === '?') {
        event.preventDefault();
        clearGo();
        setPaletteOpen(false);
        setRewindOpen(false);
        setShortcutsOpen((current) => !current);
        return;
      }

      const lower = event.key.toLowerCase();
      if (goPendingRef.current) {
        const dest = GO_SHORTCUTS[lower];
        clearGo();
        if (dest) {
          event.preventDefault();
          window.location.hash = `#/${dest}`;
        }
        return;
      }

      if (lower === 'g' && !event.shiftKey) {
        goPendingRef.current = true;
        goTimerRef.current = window.setTimeout(clearGo, 1000);
      }
    };

    window.addEventListener('keydown', onGlobalKey);
    return () => {
      clearGo();
      window.removeEventListener('keydown', onGlobalKey);
    };
  }, [handleCycleMode]);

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
    } catch (err) {
      if (
        err === 'SESSION_REJECTED' ||
        err === 'SESSION_REQUIRED' ||
        err === 'IDENTITY_UNAVAILABLE'
      )
        setActive(false);
      setError(explain(err));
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
        void session('renew').catch((err: unknown) => {
          setActive(false);
          setError(explain(err));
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
      if (tab === 'history') {
        try {
          setHistory(
            await workspace('draft.history', { ...scope, before: Number.MAX_SAFE_INTEGER }),
          );
        } catch (err) {
          setError(explain(err));
        }
      }
    } catch (err) {
      if (op === 'draft.save') playSaveSound(false);
      if (err === 'CONFLICT') setConflict(true);
      throw err;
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

  function leaveWorkspace(action: () => void) {
    if (running.current) return;
    if (dirty || root.current?.querySelector('[data-unsaved-work]')) {
      confirmAction('放弃当前分支尚未保存的编辑？', () => {
        if (!running.current) action();
      });
    } else {
      action();
    }
  }

  return (
    <div
      className={`cockpit-shell${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}${sideChatOpen ? ' is-sidechat-open' : ''}`}
    >
      <a className="skip-link" href="#main-workspace">
        跳到创作主舞台
      </a>

      {/* Left Cockpit Navigation Rail with Embedded Workspace Switcher */}
      <aside className="sidebar" aria-label="NovelOS Cockpit 导航">
        <div className="sidebar-brand">
          <a className="brand-link" href="#/overview" aria-label="返回 NovelOS 驾驶舱总览">
            <div className="brand-mark" aria-hidden="true">
              {brandLogo && !logoFailed ? (
                <img
                  src={`${import.meta.env.BASE_URL}assets/brand/${brandLogo.file}`}
                  alt=""
                  width="22"
                  height="22"
                  onError={() => setLogoFailed(true)}
                />
              ) : (
                <BrandLedgerMark size={17} />
              )}
            </div>
            {!sidebarCollapsed && (
              <div className="brand-copy">
                <strong>NovelOS</strong>
                <span>COCKPIT</span>
              </div>
            )}
          </a>
          <button
            type="button"
            className="icon-btn"
            aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
            aria-expanded={!sidebarCollapsed}
            title={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
            onClick={() => setSidebarCollapsed((v) => !v)}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen size={15} strokeWidth={1.6} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={15} strokeWidth={1.6} aria-hidden="true" />
            )}
          </button>
        </div>

        {/* Workspace & Branch Switcher (Replaces redundant Scope Bar) */}
        {!sidebarCollapsed && (
          <div className="workspace-switcher" aria-label="作品与分支切换器">
            {active ? (
              <>
                <label className="switcher-field">
                  <span className="switcher-label">作品</span>
                  <select
                    disabled={canWrite || projects.length === 0}
                    value={project?.id ?? ''}
                    onChange={(event) => {
                      const next = projects.find((item) => item.id === event.target.value);
                      if (next && next.id !== project?.id)
                        leaveWorkspace(() => void run(() => enter(next)));
                    }}
                  >
                    {projects.length === 0 ? (
                      <option value="">暂无作品（点击下方创建）</option>
                    ) : (
                      projects.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                          {item.archived ? '（只读）' : ''}
                        </option>
                      ))
                    )}
                  </select>
                </label>

                {project && branches.length > 0 && (
                  <label className="switcher-field">
                    <span className="switcher-label">
                      <GitBranch size={11} strokeWidth={1.7} aria-hidden="true" />
                      <span>分支</span>
                    </span>
                    <select
                      disabled={canWrite}
                      value={branch?.id ?? ''}
                      onChange={(event) => {
                        const next = branches.find((item) => item.id === event.target.value);
                        if (next && next.id !== branch?.id)
                          leaveWorkspace(() => void run(() => select(project, next)));
                      }}
                    >
                      {branches.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            ) : (
              <button
                type="button"
                className="swiss-btn is-primary"
                style={{ inlineSize: '100%' }}
                disabled={busy}
                onClick={() => void run(connect)}
              >
                {busy ? '正在建立会话…' : '连接作者会话'}
              </button>
            )}
          </div>
        )}

        <nav className="sidebar-nav" aria-label="主导航">
          {navigationGroups.map((group) => {
            const isCollapsible = Boolean(group.collapsible) && !sidebarCollapsed;
            const expanded = !isCollapsible || systemExpanded;
            return (
              <div className="nav-group" key={group.id}>
                {!sidebarCollapsed &&
                  (isCollapsible ? (
                    <button
                      type="button"
                      className="nav-group-toggle"
                      aria-expanded={expanded}
                      onClick={() => setSystemExpanded((v) => !v)}
                    >
                      {expanded ? (
                        <ChevronDown size={12} strokeWidth={1.7} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={12} strokeWidth={1.7} aria-hidden="true" />
                      )}
                      <span>{group.label}</span>
                    </button>
                  ) : (
                    <div className="nav-group-label">{group.label}</div>
                  ))}
                {expanded && (
                  <div className="nav-group-items">
                    {group.items.map((id) => {
                      const label = navigationLabel(id);
                      const isCurrent = page === id;
                      const badge =
                        id === 'approvals' && branchTelemetry && branchTelemetry.approvals > 0
                          ? branchTelemetry.approvals
                          : undefined;
                      return (
                        <a
                          aria-current={isCurrent ? 'page' : undefined}
                          className={isCurrent ? 'nav-item active' : 'nav-item'}
                          href={`#/${id}`}
                          key={id}
                          title={sidebarCollapsed ? `${group.label} · ${label}` : undefined}
                        >
                          <RouteIcon page={id} size={15} className="nav-item-icon" />
                          {!sidebarCollapsed && <span className="nav-text">{label}</span>}
                          {!sidebarCollapsed && badge !== undefined && (
                            <span className="nav-badge">{badge}</span>
                          )}
                        </a>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </aside>

      {/* Center Column: Single 44px Cockpit Topbar + Stage + SideChat + Bottom GoalBar */}
      <div className="cockpit-column">
        <header className="topbar">
          <div className="topbar-left">
            <nav className="topbar-breadcrumb" aria-label="当前位置">
              <span className="topbar-group-label">{activeGroup.label}</span>
              <span className="topbar-sep" aria-hidden="true">
                /
              </span>
              <h1 id="workspace-title" className="topbar-page-title">
                {pageTitle}
              </h1>
            </nav>

            {notice && (
              <span className="workbench-pill ok" role="status">
                {notice}
              </span>
            )}
          </div>

          <div className="topbar-center">
            <div
              className="spatial-segmented cockpit-mode-switch"
              role="group"
              aria-label="创作模式 (Shift+Tab)"
            >
              {COCKPIT_MODES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={mode === item.id}
                  onClick={() => {
                    setMode(item.id);
                    window.location.hash = `#/${item.defaultRoute}`;
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="topbar-right">
            <button
              type="button"
              className="topbar-cmdk-btn"
              onClick={() => setPaletteOpen(true)}
              title="打开全局命令面板 (Ctrl+K)"
            >
              <Search size={13} strokeWidth={1.6} aria-hidden="true" />
              <span>命令与跳转…</span>
              <kbd className="swiss-kbd">Ctrl K</kbd>
            </button>

            <button
              type="button"
              className="icon-btn"
              onClick={() => setRewindOpen(true)}
              title="Rewind 时间旅行检查点 (Alt+R)"
              aria-label="打开时间旅行检查点浮层"
            >
              <Clock size={15} strokeWidth={1.6} aria-hidden="true" />
            </button>

            <button
              type="button"
              className={`icon-btn${sideChatOpen ? ' is-active-btn' : ''}`}
              aria-pressed={sideChatOpen}
              onClick={() => setSideChatOpen((v) => !v)}
              title="SideChat 私密旁路抽屉 (Ctrl+Shift+L)"
              aria-label="切换 SideChat 旁路抽屉"
            >
              <MessageSquareLock size={15} strokeWidth={1.6} aria-hidden="true" />
            </button>

            <button
              type="button"
              className={`session-pill is-${active ? 'connected' : kernelHealth}`}
              disabled={busy}
              onClick={() => {
                if (active) {
                  leaveWorkspace(
                    () =>
                      void run(async () => {
                        await session('logout');
                        setActive(false);
                      }),
                  );
                } else {
                  void run(connect);
                }
              }}
              title={active ? '作者会话已连接（点击断开）' : '点击建立作者会话'}
            >
              <span className="status-dot" aria-hidden="true" />
              <span>{active ? '会话已连' : '连接会话'}</span>
            </button>
          </div>
        </header>

        {isNonPrimaryBranch && branch && (
          <div className="branch-warning-bar" role="status">
            <span>当前处于非主分支「{branch.name}」— 所有草稿与提案仅隔离作用于该分支</span>
            <span>{project?.name}</span>
          </div>
        )}

        <div className="cockpit-body-row">
          <main
            id="main-workspace"
            ref={root}
            className={`main-stage creative-workspace${writing || !visible ? ' creative-workspace-wide' : ''}`}
            aria-labelledby="workspace-title"
          >
            {error && (
              <div style={{ padding: '10px 20px 0' }}>
                <p role="alert">{error}</p>
              </div>
            )}
            {active && scopeMismatch && (
              <div style={{ padding: '10px 20px 0' }}>
                <p role="status">此链接属于其他作品或分支。请先在左上角切换到对应范围。</p>
              </div>
            )}

            <InlineConfirmation pending={confirmation} onClose={() => setConfirmation(undefined)} />
            {!visible && overviewMode === 'director' && (
              <Suspense
                fallback={
                  <div className="muted" style={{ padding: 24 }}>
                    正在加载总导演主控台…
                  </div>
                }
              >
                <DirectorHomeChat
                  active={active}
                  scope={active ? scope : undefined}
                  projectName={project?.name}
                  branchName={branch?.name}
                  readOnly={archived}
                  onConnect={() => void run(connect)}
                  onQuickCreateProject={async (name) => {
                    const receipt = await mutate(['project.create', name], (commandId) =>
                      workspace('project.create', { commandId, name }),
                    );
                    const list = await workspace('project.list', {});
                    setProjects(list);
                    const created = list.find((item) => item.id === receipt.project_id);
                    if (created) await enter(created);
                    if (!receipt.branch_id) return undefined;
                    return { projectId: receipt.project_id, branchId: receipt.branch_id };
                  }}
                  onOpenSpatial={() => setOverviewMode('spatial')}
                />
              </Suspense>
            )}

            {!visible && overviewMode === 'spatial' && (
              <div style={{ padding: '12px 20px 0', display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="primary"
                  onClick={() => setOverviewMode('director')}
                >
                  返回总导演主控对话
                </button>
              </div>
            )}

            <SpatialHome
              key={active ? `${project?.id ?? ''}:${branch?.id ?? ''}` : 'disconnected'}
              visible={!visible && overviewMode === 'spatial'}
              active={active}
              scopeLabel={scopeLabel}
              projects={active ? projects : []}
              branches={active && project ? branches : []}
              projectId={active ? project?.id : undefined}
              branchId={active ? branch?.id : undefined}
              telemetry={branchTelemetry}
              busy={canWrite}
              onProject={(item) => {
                if (item.id !== project?.id) leaveWorkspace(() => void run(() => enter(item)));
              }}
              onBranch={(item) => {
                if (project && item.id !== branch?.id)
                  leaveWorkspace(() => void run(() => select(project, item)));
              }}
              onOpenRewind={() => setRewindOpen(true)}
              onOpenSideChat={() => setSideChatOpen(true)}
            />

            <Suspense
              fallback={
                <div className="muted" style={{ padding: 24 }}>
                  正在加载工作区模块…
                </div>
              }
            >
              {active && page === 'backups' && (
                <div className="workspace-body-stack">
                  <Backups
                    canRestore={!project}
                    onRestore={() => {
                      retries.current.clear();
                      setActive(false);
                      setProjects([]);
                      setNotice('已切换到恢复后的作品库。请重新连接作者会话。');
                    }}
                  />
                </div>
              )}

              {page === 'settings' && (
                <div className="workspace-body-stack">
                  <SettingsCenter
                    projectId={active ? project?.id : undefined}
                    projectName={active ? project?.name : undefined}
                    archived={archived}
                    skin={skin}
                    onSelectSkin={handleSelectSkin}
                    onRestore={() => {
                      retries.current.clear();
                      setActive(false);
                      setProjects([]);
                      setNotice('已切换到恢复后的作品库。请重新连接作者会话。');
                    }}
                  />
                </div>
              )}

              {active && page === 'command' && (
                <div className="workspace-body-stack" style={{ paddingBlockEnd: 0 }}>
                  <CommandOverview
                    busy={busy}
                    onOpen={(projectId, branchId, approvals) => {
                      const item = projects.find((candidate) => candidate.id === projectId);
                      if (!item) return;
                      leaveWorkspace(
                        () =>
                          void run(async () => {
                            if (project?.id !== projectId || branch?.id !== branchId)
                              await enter(item, branchId);
                            if (approvals) window.location.hash = '#/approvals';
                            else
                              requestAnimationFrame(() =>
                                document
                                  .getElementById('branch-command')
                                  ?.scrollIntoView({ block: 'start' }),
                              );
                          }),
                      );
                    }}
                  />
                </div>
              )}

              {page === 'agents' && (
                <div className="workspace-body-stack">
                  <div className="spatial-segmented" role="tablist" aria-label="Agent 工作台模式">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={agentView === 'chat'}
                      aria-pressed={agentView === 'chat'}
                      onClick={() => setAgentView('chat')}
                    >
                      多轮长对话 &amp; 并行线程
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={agentView === 'batch'}
                      aria-pressed={agentView === 'batch'}
                      onClick={() => setAgentView('batch')}
                    >
                      结构化专家工作流
                    </button>
                  </div>
                  {agentView === 'chat' ? (
                    <AgentChatWorkbench
                      scope={active ? scope : undefined}
                      scopeLabel={scopeLabel}
                      readOnly={archived || !active}
                    />
                  ) : active && scope ? (
                    <AgentCenter
                      key={workflowId ?? 'agents'}
                      {...scope}
                      readOnly={archived}
                      workflowId={workflowId}
                    />
                  ) : (
                    <p className="work-note">请先连接作者会话并选择作品与分支。</p>
                  )}
                </div>
              )}

              <div
                className="workspace-body-stack"
                hidden={!visible || page === 'backups' || page === 'settings' || page === 'agents'}
              >
                {!active ? (
                  <section className="glass-surface-card" style={{ display: 'grid', gap: 12 }}>
                    <h2 style={{ margin: 0, fontSize: 16 }}>建立本地作者会话</h2>
                    <p className="work-note" style={{ margin: 0 }}>
                      NovelOS
                      采用本地私有桌面通道保护作品隔离与审批主权，点击下方按钮即可连接本地库。
                    </p>
                    <div className="work-row">
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={busy}
                        onClick={() => void run(connect)}
                      >
                        {busy ? '连接中…' : '连接作者会话'}
                      </button>
                    </div>
                  </section>
                ) : !project ? (
                  <section className="glass-surface-card" aria-label="选择或创建作品">
                    <div className="work-row" style={{ marginBlockEnd: 12 }}>
                      <h2 style={{ margin: 0, fontSize: 16 }}>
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
                    <ul className="work-list" style={{ marginBlockStart: 12 }}>
                      {projects.map((item) => (
                        <li key={item.id} style={{ justifyContent: 'space-between' }}>
                          <div className="work-row">
                            <strong>{item.name}</strong>
                            <span className="workbench-pill">元数据 v{item.version}</span>
                            {item.archived && <span className="workbench-pill warn">已归档</span>}
                          </div>
                          <button
                            className="btn-primary"
                            disabled={canWrite}
                            onClick={() => void run(() => enter(item))}
                          >
                            打开作品
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : (
                  <>
                    {/* Only show Project/Branch management & sub-tabs inside the Projects Library page */}
                    {page === 'projects' && (
                      <section
                        className="glass-surface-card"
                        style={{ display: 'grid', gap: 12 }}
                        aria-label="作品与分支管理"
                      >
                        <div className="work-row" style={{ justifyContent: 'space-between' }}>
                          <div className="work-row">
                            <h2 style={{ margin: 0, fontSize: 16 }}>{project.name}</h2>
                            {branch && <span className="workbench-pill">分支：{branch.name}</span>}
                            {archived && <span className="workbench-pill warn">已归档 · 只读</span>}
                          </div>
                          <div className="work-row">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                leaveWorkspace(() => {
                                  setProject(undefined);
                                  setBranch(undefined);
                                  setContent('');
                                  setDraft({ version: 0, content: '' });
                                });
                              }}
                            >
                              全部作品列表
                            </button>
                            <button type="button" onClick={() => setRewindOpen(true)}>
                              <Clock size={13} strokeWidth={1.6} aria-hidden="true" />
                              <span>Rewind 时间旅行</span>
                            </button>
                          </div>
                        </div>

                        <details
                          className="workspace-manage-details"
                          style={{ marginInlineStart: 0 }}
                        >
                          <summary>重命名、创建分支与归档设置</summary>
                          <div className="workspace-manage-body">
                            <button
                              disabled={canWrite || dirty}
                              onClick={() => {
                                const op = archived ? 'project.unarchive' : 'project.archive';
                                confirmAction(
                                  archived
                                    ? '恢复此作品的编辑权限？'
                                    : '归档此作品？所有分支将变为只读。',
                                  () =>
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
                                    }),
                                );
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
                                  const args = {
                                    projectId: project.id,
                                    expected: project.version,
                                    name,
                                  };
                                  await mutate(['project.rename', args], (commandId) =>
                                    workspace('project.rename', { ...args, commandId }),
                                  );
                                  const list = await workspace('project.list', {});
                                  setProjects(list);
                                  setProject(
                                    list.find((item) => item.id === project.id) ?? project,
                                  );
                                })
                              }
                            />
                            <NameForm
                              label="新分支名称"
                              button="创建空分支"
                              disabled={canWrite || archived}
                              onSave={(name) =>
                                run(async () => {
                                  const args = {
                                    projectId: project.id,
                                    expected: project.version,
                                    name,
                                  };
                                  await mutate(['branch.create', args], (commandId) =>
                                    workspace('branch.create', { ...args, commandId }),
                                  );
                                  setBranches(
                                    await workspace('branch.list', { projectId: project.id }),
                                  );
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
                                    const items = await workspace('branch.list', {
                                      projectId: project.id,
                                    });
                                    setBranches(items);
                                    setBranch(
                                      items.find((item) => item.id === branch.id) ?? branch,
                                    );
                                  })
                                }
                              />
                            )}
                          </div>
                        </details>

                        <nav className="spatial-segmented" aria-label="作品视图">
                          <button aria-pressed={tab === 'draft'} onClick={() => setTab('draft')}>
                            草稿便签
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
                          <button
                            aria-pressed={tab === 'approvals'}
                            onClick={() => setTab('approvals')}
                          >
                            审批
                          </button>
                          <button
                            aria-pressed={tab === 'blueprints'}
                            onClick={() => setTab('blueprints')}
                          >
                            蓝图
                          </button>
                          <button
                            aria-pressed={tab === 'research'}
                            onClick={() => setTab('research')}
                          >
                            研究
                          </button>
                          <button aria-pressed={tab === 'story'} onClick={() => setTab('story')}>
                            故事档案
                          </button>
                        </nav>
                      </section>
                    )}

                    {tab === 'draft' && (
                      <div className="glass-surface-card work-editor">
                        <label htmlFor="ordinary-draft">
                          分支总草稿便签 · {dirty ? '有未保存编辑' : `版本 ${draft.version}`}
                        </label>
                        <textarea
                          id="ordinary-draft"
                          rows={12}
                          value={content}
                          disabled={busy}
                          readOnly={archived}
                          onChange={(event) => setContent(event.target.value)}
                        />
                        <div className="work-row">
                          <button
                            className="btn-primary"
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
                            创建检查点快照
                          </button>
                          <button
                            disabled={canWrite || dirty || !draft.version}
                            onClick={() => void run(exportDraft)}
                          >
                            导出已保存版本
                          </button>
                          <label className="work-row">
                            <input
                              type="checkbox"
                              checked={soundEnabled}
                              onChange={(event) => toggleSound(event.currentTarget.checked)}
                            />
                            <span>保存提示音</span>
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
                                confirmAction(
                                  '保留当前编辑，并采用磁盘版本作为下一次保存的基准？',
                                  () => {
                                    setDraft(comparison);
                                    setComparison(undefined);
                                    setConflict(false);
                                  },
                                );
                              }}
                            >
                              采用磁盘版本为基准
                            </button>
                          )}
                        </div>
                        {conflict && comparison && (
                          <pre aria-label="磁盘草稿">{comparison.content}</pre>
                        )}
                      </div>
                    )}

                    {tab === 'history' && (
                      <section className="glass-surface-card" aria-label="版本历史">
                        {!history.length && <p className="work-note">尚无普通草稿版本。</p>}
                        <ul className="work-list">
                          {history.map((entry) => (
                            <li key={entry.version} style={{ justifyContent: 'space-between' }}>
                              <button
                                disabled={canWrite}
                                onClick={() =>
                                  void run(async () => {
                                    if (scope)
                                      setComparison(
                                        await workspace('draft.read', {
                                          ...scope,
                                          source: entry.version,
                                        }),
                                      );
                                  })
                                }
                              >
                                对比版本 v{entry.version}
                              </button>
                              <time className="work-note" dateTime={entry.created_at}>
                                {new Date(entry.created_at).toLocaleString()}
                              </time>
                            </li>
                          ))}
                        </ul>
                        {history.length >= 50 && (
                          <button
                            style={{ marginBlockStart: 8 }}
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
                          <div style={{ marginBlockStart: 12 }}>
                            <Diff older={comparison} current={draft} />
                            <button
                              style={{ marginBlockStart: 10 }}
                              className="btn-primary"
                              disabled={
                                canWrite || archived || dirty || comparison.version >= draft.version
                              }
                              onClick={() => {
                                confirmAction(
                                  `以版本 ${comparison.version} 的正文创建新版本？`,
                                  () => void run(() => writeDraft('draft.restore', comparison)),
                                );
                              }}
                            >
                              恢复为新版本
                            </button>
                          </div>
                        )}
                      </section>
                    )}

                    {tab === 'assets' && scope && visible && (
                      <BranchMedia
                        key={scope.branchId}
                        scope={scope}
                        items={assets}
                        readOnly={archived}
                      />
                    )}

                    {scope && (
                      <div key={scope.branchId}>
                        {page === 'command' && (
                          <CommandCenter
                            scope={scope}
                            readOnly={archived}
                            workflowId={workflowId}
                          />
                        )}
                        {page === 'memory' && (
                          <div className="workspace-body-stack" style={{ padding: 0 }}>
                            <MemoryKnowledgeHub
                              scope={scope}
                              readOnly={archived}
                              initialTab="memgraph"
                            />
                            <MemoryCenter scope={scope} readOnly={archived} />
                          </div>
                        )}
                        {page === 'advisor' && <CreativeAdvisor scope={scope} />}
                        {page === 'agents' && (
                          <AgentCenter
                            key={workflowId ?? 'agents'}
                            {...scope}
                            readOnly={archived}
                            workflowId={workflowId}
                          />
                        )}
                        {page === 'extensions' && (
                          <div className="workspace-body-stack" style={{ padding: 0 }}>
                            <CoworkSkillHub scope={scope} readOnly={archived} />
                            <MemoryKnowledgeHub
                              scope={scope}
                              readOnly={archived}
                              initialTab="mcp"
                            />
                            <ExtensionCenter scope={scope} readOnly={archived} />
                          </div>
                        )}
                        {page === 'outcomes' && (
                          <Outcomes scope={scope} title={project.name} readOnly={archived} />
                        )}
                        <WorkspacePane active={page === 'style'}>
                          <div style={{ display: 'grid', gap: 14 }}>
                            <StyleLayerOverview />
                            <StyleProfile {...scope} layer="author" readOnly={archived} />
                            <StyleProfile {...scope} layer="project" readOnly={archived} />
                          </div>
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
                          <div style={{ display: 'grid', gap: 12 }}>
                            {page === 'world' && (
                              <details className="story-history">
                                <summary>核心正史（只读查看与历史版本）</summary>
                                <ProtectedVersions
                                  scope={scope}
                                  readOnly={archived}
                                  target="canon"
                                />
                              </details>
                            )}
                            <div className="work-row">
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
                            </div>
                            <StoryWorkspace
                              scope={scope}
                              readOnly={archived}
                              target={page === 'world' ? target : undefined}
                            />
                          </div>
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
                          <div style={{ display: 'grid', gap: 14 }}>
                            <BraindumpBoard scope={scope} readOnly={archived} />
                            <StoryWorkspace
                              scope={scope}
                              readOnly={archived}
                              allowedKinds={['story_arc', 'story_fact', 'foreshadowing']}
                              heading="剧情工作室"
                              target={page === 'plot' ? target : undefined}
                            />
                          </div>
                        </WorkspacePane>
                        <WorkspacePane active={page === 'timeline'}>
                          <div style={{ display: 'grid', gap: 14 }}>
                            <SwimlaneTimeline scope={scope} readOnly={archived} />
                            <StoryWorkspace
                              scope={scope}
                              readOnly={archived}
                              allowedKinds={['narrative_event']}
                              heading="时间线"
                              target={page === 'timeline' ? target : undefined}
                            />
                          </div>
                        </WorkspacePane>
                        <WorkspacePane active={visible && writing}>
                          <StoryWorkspace
                            scope={scope}
                            readOnly={archived}
                            chaptersOnly
                            target={writing ? target : undefined}
                            workflowId={writing ? workflowId : undefined}
                          />
                          <div
                            className="work-row"
                            style={{
                              padding: '10px 18px',
                              borderBlockStart: '1px solid var(--border-subtle)',
                              background: 'var(--surface-canvas)',
                            }}
                          >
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
                              导出全书已保存正文（Markdown）
                            </button>
                          </div>
                        </WorkspacePane>
                        <WorkspacePane active={visible && tab === 'research'}>
                          <div style={{ display: 'grid', gap: 12 }}>
                            <div className="work-row">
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
                            </div>
                            <ResearchWorkspace
                              scope={scope}
                              readOnly={archived}
                              target={page === 'research' ? target : undefined}
                            />
                          </div>
                        </WorkspacePane>
                      </div>
                    )}
                  </>
                )}
              </div>
            </Suspense>
          </main>

          {/* Auxiliary SideChat Drawer (Non-blocking Private Advisor & Branch Pulse) */}
          <SideChat
            key={`${scope?.projectId}/${scope?.branchId}/${sideChatRevision}`}
            open={sideChatOpen}
            onClose={() => setSideChatOpen(false)}
            scope={scope}
            scopeLabel={scopeLabel}
            telemetry={branchTelemetry}
          />
        </div>

        {/* Persistent Cockpit GlanceBar / GoalBar */}
        <GoalBar
          mode={mode}
          onCycleMode={handleCycleMode}
          projectName={project?.name}
          branchName={branch?.name}
          isNonPrimaryBranch={isNonPrimaryBranch}
          telemetry={branchTelemetry}
          skin={skin}
          onCycleSkin={handleCycleSkin}
          sideChatOpen={sideChatOpen}
          onToggleSideChat={() => setSideChatOpen((v) => !v)}
          onOpenRewind={() => setRewindOpen(true)}
          onOpenShortcuts={() => setShortcutsOpen(true)}
        />
      </div>

      {/* Native Top-Layer Modals */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        currentPage={page}
        onSelectSkin={handleSelectSkin}
        onToggleSideChat={() => setSideChatOpen((v) => !v)}
        onOpenRewind={() => setRewindOpen(true)}
        onCycleMode={handleCycleMode}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
      />

      <RewindOverlay
        open={rewindOpen}
        onClose={() => setRewindOpen(false)}
        scope={scope}
        scopeLabel={scopeLabel}
        currentDraft={draft}
        dirty={dirty}
        readOnly={archived || !active || busy}
        onRestore={async (older) => {
          if (!scope || archived || !active || dirty || running.current) throw 'CONFLICT';
          running.current = true;
          setBusy(true);
          try {
            await writeDraft('draft.restore', older);
          } finally {
            running.current = false;
            setBusy(false);
          }
        }}
        onResetConversation={
          scope ? () => setSideChatRevision((revision) => revision + 1) : undefined
        }
      />

      <ShortcutCheatsheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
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
      <label className="work-row">
        <span>{label}</span>
        <input name="name" required maxLength={120} defaultValue={initial} disabled={disabled} />
      </label>
      <button className="btn-primary" disabled={disabled}>
        {button}
      </button>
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
        <h3>历史 · v{older.version}</h3>
        {render(a)}
      </div>
      <div>
        <h3>当前已保存 · v{current.version}</h3>
        {render(b)}
      </div>
    </div>
  );
}
