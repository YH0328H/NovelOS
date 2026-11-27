import { useEffect, useState } from 'react';
import type { paths } from '../../../packages/shared-types/api';
import { Workspace } from './Workspace';
import { approvalTarget, currentRoute, storyTarget, workflowTarget } from './workspace-navigation';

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

export type KernelHealth = 'checking' | 'connected' | 'unavailable';

export default function App() {
  const [health, setHealth] = useState<KernelHealth>('checking');
  const [hash, setHash] = useState(() => window.location.hash);

  const [page, title] = currentRoute(hash);
  const target = storyTarget(hash);

  useEffect(() => {
    const sync = () => setHash(window.location.hash);
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  useEffect(() => {
    const isDesktopProd =
      typeof window !== 'undefined' && '__TAURI__' in window && !import.meta.env.DEV;
    if (isDesktopProd) {
      setHealth('connected');
      return;
    }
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
    <Workspace
      page={page}
      pageTitle={title}
      kernelHealth={health}
      target={target}
      proposalId={approvalTarget(hash)}
      workflowId={workflowTarget(hash)}
    />
  );
}
