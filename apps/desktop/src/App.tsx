import { useEffect, useState } from 'react';
import type { paths } from '../../../packages/shared-types/api';
import { approvedBrandLogo } from './brand-asset';
import brandManifest from './brand-assets.json';
import { CommandPalette } from './CommandPalette';
import {
  BrandLedgerMark,
  CompassIcon,
  DomainIcon,
  SearchIcon,
  SidebarToggleIcon,
} from './NarrativeIcons';
import { Workspace } from './Workspace';
import {
  approvalTarget,
  currentRoute,
  navigationGroupFor,
  navigationGroups,
  navigationLabel,
  storyTarget,
  workflowTarget,
} from './workspace-navigation';

type HealthResponse =
  paths['/api/v1/health']['get']['responses'][200]['content']['application/json'];

function isHealthy(value: unknown): value is HealthResponse {
  return (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    value.status === 'ok' &&
    'service' in value &&
    value.service === 'novelos-api'
  );
}

const rawApiPort = import.meta.env.VITE_NOVELOS_API_PORT ?? '8000';
const apiPort =
  /^\d{1,5}$/.test(rawApiPort) && Number(rawApiPort) > 0 && Number(rawApiPort) <= 65535
    ? rawApiPort
    : '8000';
const healthPath = '/api/v1/health' satisfies keyof paths;
const healthUrl = `http://127.0.0.1:${apiPort}${healthPath}`;
const brandLogo = approvedBrandLogo(brandManifest);

const healthLabel = {
  checking: '检查本地内核',
  connected: '本地内核已连接',
  unavailable: '本地内核未联通',
};

export default function App() {
  const [health, setHealth] = useState<keyof typeof healthLabel>('checking');
  const [logoFailed, setLogoFailed] = useState(false);
  const [hash, setHash] = useState(() => window.location.hash);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [spatialDrawerOpen, setSpatialDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [page, title] = currentRoute(hash);
  const activeGroup = navigationGroupFor(page);
  const target = storyTarget(hash);
  const isSpatial = page === 'overview';

  useEffect(() => {
    const sync = () => {
      setHash(window.location.hash);
      setSpatialDrawerOpen(false);
    };
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  useEffect(() => {
    const onGlobalKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((current) => !current);
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3000);
    let active = true;
    void fetch(healthUrl, { signal: controller.signal, credentials: 'omit', redirect: 'error' })
      .then(async (response) => {
        if (!response.ok) return false;
        return isHealthy(await response.json());
      })
      .then((ok) => {
        if (active) setHealth(ok ? 'connected' : 'unavailable');
      })
      .catch(() => {
        if (active) setHealth('unavailable');
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

  return (
    <div
      className={`app-shell${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}${isSpatial ? ' is-spatial-route' : ''}${isSpatial && spatialDrawerOpen ? ' is-spatial-drawer-open' : ''}`}
    >
      <a className="skip-link" href="#main-workspace">
        跳到工作区
      </a>

      {isSpatial && spatialDrawerOpen && (
        <div
          className="sidebar-backdrop"
          aria-hidden="true"
          onClick={() => setSpatialDrawerOpen(false)}
        />
      )}

      <aside className="sidebar" aria-label="生态导航栏">
        <div className="sidebar-brand">
          <a className="brand-link" href="#/overview" aria-label="返回 NovelOS 空间总览">
            <div className="brand-mark" aria-hidden="true">
              {brandLogo && !logoFailed ? (
                <img
                  src={`${import.meta.env.BASE_URL}assets/brand/${brandLogo.file}`}
                  alt=""
                  width="32"
                  height="32"
                  onError={() => setLogoFailed(true)}
                />
              ) : (
                <BrandLedgerMark size={22} />
              )}
            </div>
            {!sidebarCollapsed && (
              <div className="brand-copy">
                <strong>NovelOS</strong>
                <span>叙事测绘台</span>
              </div>
            )}
          </a>
          <button
            type="button"
            className="sidebar-toggle-btn"
            aria-label={sidebarCollapsed ? '展开侧边导航' : '收起侧边导航'}
            aria-expanded={!sidebarCollapsed}
            title={sidebarCollapsed ? '展开导航' : '收起导航'}
            onClick={() => setSidebarCollapsed((current) => !current)}
          >
            <SidebarToggleIcon collapsed={sidebarCollapsed} />
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="主导航">
          {navigationGroups.map((group) => (
            <div
              className={`nav-group${group.accent ? ` domain-${group.accent}` : ''}`}
              key={group.id}
            >
              {!sidebarCollapsed && (
                <div className="nav-group-label">
                  {group.accent ? (
                    <DomainIcon domain={group.accent} size={13} className="nav-group-icon" />
                  ) : (
                    <CompassIcon size={13} className="nav-group-icon" />
                  )}
                  <span>{group.label}</span>
                </div>
              )}
              <div className="nav-group-items">
                {group.items.map((id) => {
                  const label = navigationLabel(id);
                  const active = page === id;
                  return (
                    <a
                      aria-current={active ? 'page' : undefined}
                      className={active ? 'nav-item active' : 'nav-item'}
                      href={`#/${id}`}
                      key={id}
                      title={sidebarCollapsed ? `${group.label} · ${label}` : undefined}
                    >
                      <span className="nav-marker" aria-hidden="true" />
                      {!sidebarCollapsed && <span className="nav-text">{label}</span>}
                    </a>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {!sidebarCollapsed && (
          <div className="sidebar-footer">
            <span className="sidebar-footer-title">LOCAL FIRST</span>
            <span className="sidebar-footer-meta">桌面创作工作台</span>
          </div>
        )}
      </aside>

      <main id="main-workspace" className="main-panel">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className={`topbar-icon-btn${isSpatial ? ' spatial-menu-btn' : ' mobile-nav-btn'}`}
              aria-label={
                isSpatial
                  ? spatialDrawerOpen
                    ? '关闭生态导航抽屉'
                    : '打开生态导航抽屉'
                  : sidebarCollapsed
                    ? '展开侧边导航'
                    : '收起侧边导航'
              }
              aria-expanded={isSpatial ? spatialDrawerOpen : !sidebarCollapsed}
              title={isSpatial ? '全部 19 页导航目录' : undefined}
              onClick={() =>
                isSpatial
                  ? setSpatialDrawerOpen((current) => !current)
                  : setSidebarCollapsed((current) => !current)
              }
            >
              <SidebarToggleIcon collapsed={isSpatial ? !spatialDrawerOpen : sidebarCollapsed} />
            </button>
            <div className="topbar-breadcrumb">
              <span
                className={`topbar-domain-tag${activeGroup.accent ? ` domain-${activeGroup.accent}` : ''}`}
              >
                {activeGroup.label}
              </span>
              <span className="topbar-sep" aria-hidden="true">
                /
              </span>
              <span className="breadcrumb">{title}</span>
            </div>
          </div>

          <div className="topbar-right">
            <button
              type="button"
              className="topbar-cmdk-btn"
              onClick={() => setPaletteOpen(true)}
              title="打开全局命令面板 (Ctrl+K)"
            >
              <SearchIcon size={13} />
              <span>快速跳转</span>
              <kbd className="cmdk-kbd">Ctrl K</kbd>
            </button>
            {!isSpatial && (
              <a className="topbar-quick-link" href="#/overview">
                <CompassIcon size={14} />
                <span>测绘台</span>
              </a>
            )}
            <div className={`system-status is-${health}`} role="status">
              <span className="status-dot" aria-hidden="true" />
              <span>{healthLabel[health]}</span>
            </div>
          </div>
        </header>

        <Workspace
          page={page}
          target={target}
          proposalId={approvalTarget(hash)}
          workflowId={workflowTarget(hash)}
        />
      </main>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} currentPage={page} />
    </div>
  );
}
