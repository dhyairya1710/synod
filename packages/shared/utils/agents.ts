import config from '../../../boss/plugins.json';
import type { Routes } from '../workflows/boss';
const routes = config.models;

export const agents = {
  codex: 'Codex',
  antigravity: 'Antigravity',
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  cursor: 'Cursor',
} as const;
export type AgentId = keyof typeof agents;
export type BossChoice = AgentId | 'manual' | 'server';
export type AgentScan = { installed: AgentId[]; origin: string };
export const agentId = (value: string) => (Object.keys(agents) as AgentId[]).find((id) => value === '@' + id);
export function handoff(value: string) {
  const id = agentId(value);
  return value === 'manual' || (!!id && id !== 'codex');
}
export function routeLabel(value: string) {
  const id = agentId(value);
  return id ? agents[id] : value;
}
export function preset(choice: BossChoice, id = ''): Routes {
  if (choice === 'manual') return { ...routes };
  const lead = choice === 'server' ? id.trim() : '@' + choice;
  return { ...routes, triage_grill: lead, plan: lead, build: lead, verify: lead };
}
export function selectedBoss(value: Routes): BossChoice {
  if (value.triage_grill === 'local') return 'manual';
  return agentId(value.triage_grill) ?? 'server';
}
export function bossName(value: Routes) {
  if (value.triage_grill === 'local')
    return Object.entries(routes).every(([k, v]) => value[k as keyof Routes] === v) ? 'Manual' : 'Custom';
  return routeLabel(value.triage_grill);
}
