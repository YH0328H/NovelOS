import { useEffect, useState } from 'react';
import type { paths } from '../../../packages/shared-types/api';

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

const healthLabel = {
  checking: '正在检查 API',
  connected: 'API 已联通',
  unavailable: 'API 未联通',
};

const navigation = [
  ['overview', '总览'],
  ['projects', '作品项目'],
  ['studio', '创作工作室'],
  ['writing', '写作工作台'],
  ['world', '故事与世界观'],
  ['characters', '人物档案'],
  ['research', '研究中心'],
  ['agents', 'Agent 中心'],
  ['command', 'Command Center'],
] as const;

function currentRoute() {
  return navigation.find(([id]) => window.location.hash === `#/${id}`) ?? navigation[0];
}

export default function App() {
  const [health, setHealth] = useState<keyof typeof healthLabel>('checking');
  const [[page, title], setRoute] = useState(currentRoute);

  useEffect(() => {
    const sync = () => setRoute(currentRoute());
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
        <div className="brand-mark">N</div>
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

        {page === 'overview' ? (
          <div className="content">
            <section className="welcome-block">
              <div className="eyebrow">AI-NATIVE CREATIVE ECOSYSTEM</div>
              <h1>让创作，拥有自己的系统。</h1>
              <p>从一个模糊的想法开始，逐步构建作品、知识与长期创作能力。</p>
            </section>

            <section className="section-heading">
              <div>
                <span className="eyebrow">GET STARTED</span>
                <h2>创作空间</h2>
              </div>
              <span className="muted">工程初始化版本</span>
            </section>

            <div className="starter-grid">
              <article className="starter-card primary-card">
                <div className="card-icon">＋</div>
                <h3>创建第一部作品</h3>
                <p>建立独立作品空间，开始整理创意、人物、世界观和剧情。</p>
                <span className="card-hint">PROJECT DOMAIN · PLANNED</span>
              </article>
              <article className="starter-card">
                <div className="card-icon secondary">✦</div>
                <h3>创作引擎</h3>
                <p>把模糊创意转化为可讨论、可确认的创作方向。</p>
                <span className="card-hint">CREATIVE ENGINE · NEXT PHASE</span>
              </article>
              <article className="starter-card">
                <div className="card-icon secondary">⌘</div>
                <h3>运行指挥中心</h3>
                <p>观察任务、Agent、上下文和资源的运行状态。</p>
                <span className="card-hint">COMMAND CENTER · PLANNED</span>
              </article>
            </div>

            <div className="notice-panel">
              <div className="notice-indicator" />
              <div>
                <strong>NovelOS 工程骨架已建立</strong>
                <p>
                  当前版本用于验证桌面端与后端开发环境。作品管理、创作引擎和智能运行能力将在后续开发阶段逐步接入。
                </p>
              </div>
            </div>
          </div>
        ) : (
          <section className="content" aria-labelledby="section-title">
            <h1 id="section-title">{title}</h1>
            <p className="muted">尚未开放</p>
          </section>
        )}
      </main>
    </div>
  );
}
