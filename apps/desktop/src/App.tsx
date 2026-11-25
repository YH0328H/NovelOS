import { useEffect, useState } from 'react';
import type { paths } from '../../../packages/shared-types/api';
import { approvedBrandLogo } from './brand-asset';
import brandManifest from './brand-assets.json';
import { Workspace } from './Workspace';
import { approvalTarget, currentRoute, navigation, storyTarget, workflowTarget } from './workspace-navigation';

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
  checking: '正在检查 API',
  connected: 'API 已联通',
  unavailable: 'API 未联通',
};

export default function App() {
  const [health, setHealth] = useState<keyof typeof healthLabel>('checking');
  const [logoFailed, setLogoFailed] = useState(false);
  const [hash, setHash] = useState(() => window.location.hash);
  const [page, title] = currentRoute(hash);
  const target = storyTarget(hash);

  useEffect(() => {
    const sync = () => setHash(window.location.hash);
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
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
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-mark" aria-hidden="true">
          {brandLogo && !logoFailed ? (
            <img
              src={`${import.meta.env.BASE_URL}assets/brand/${brandLogo.file}`}
              alt=""
              width="38"
              height="38"
              onError={() => setLogoFailed(true)}
            />
          ) : (
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="1.8" opacity="0.55" />
              <path d="M7.5 16.5V7.5L16.5 16.5V7.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </div>
        <div className="brand-copy">
          <strong>NovelOS</strong>
          <span>Creative Ecosystem</span>
        </div>
        <div className="workspace-label">WORKSPACE</div>
        <nav aria-label="主导航">
          {navigation.map(([id, label]) => (
            <a
              aria-current={page === id ? 'page' : undefined}
              className={page === id ? 'nav-item active' : 'nav-item'}
              href={`#/${id}`}
              key={id}
            >
              <span className="nav-dot" aria-hidden="true" />
              {label}
            </a>
          ))}
        </nav>
        <div className="sidebar-footer">LOCAL WORKSPACE · V0.1</div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div>
            <span className="muted">工作空间</span>
            <span className="breadcrumb"> / {title}</span>
          </div>
          <div className="system-status" role="status">
            {health === 'connected' && <span className="status-dot" aria-hidden="true" />}
            {healthLabel[health]}
          </div>
        </header>

        <Workspace page={page} target={target} proposalId={approvalTarget(hash)} workflowId={workflowTarget(hash)} />
      </main>
    </div>
  );
}
