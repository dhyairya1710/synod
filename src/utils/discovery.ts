import { useEffect, useState } from 'react';
import { validateRoutes, type Routes } from '../boss';
import { type AgentScan, agentId } from './agents';

export const serverRoute = (v: string) => !agentId(v) && v !== 'manual' && v !== 'local';

export function useDiscovery(enabled: boolean) {
  const [scan, setScan] = useState<AgentScan>();
  const [count, setCount] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled || !window.electronAPI) return;
    let live = true;
    Promise.all([window.electronAPI.installedAgents(), window.electronAPI.modelOrigin()])
      .then(([installed, origin]) => {
        if (live) setScan({ installed, origin });
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [enabled, count]);
  return {
    scan,
    failed,
    refresh: () => {
      setScan(undefined);
      setFailed(false);
      setCount((n) => n + 1);
    },
  };
}

export function checkBoss(value: Routes, scan?: AgentScan) {
  if (Object.values(value).some((v) => !v.trim()))
    throw Error('Enter a model ID for each stage using a server.');
  validateRoutes(value);
  if (!window.electronAPI) return;
  if (!scan && Object.values(value).some((v) => v === '@codex' || serverRoute(v)))
    throw Error('Rescan installed apps and wait for the check to finish.');
  if (Object.values(value).includes('@codex') && !scan?.installed.includes('codex'))
    throw Error('Codex CLI was not found. Rescan after installing it, or choose a different Boss AI.');
  if (Object.values(value).some(serverRoute) && !scan?.origin.startsWith('http'))
    throw Error('Set SYNOD_CHAT_URL to a valid HTTPS or local endpoint, then restart Synod.');
}
