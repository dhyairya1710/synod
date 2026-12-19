import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ConnectionStatus, ModelDialog } from './ModelSetup';
import { finding } from './runnerStatus';
import { defaults, parseDiscovery, validateConfig } from '../adapters/webTasks';
import { modelFeedback } from '../adapters/webConversation';
import type { WebChat } from './webRuntime';

describe('browser setup', () => {
  it('rejects mixed roles, other models and non-guided restricted tasks', () => {
    const c = defaults(['codex-api']);
    expect(validateConfig(c,['codex-api'])).toBe('');
    expect(validateConfig({...c, planner:'codex'},['codex-api','codex'])).toContain('every role');
    expect(validateConfig({...c, model:'other'},['codex-api'])).toContain('gpt-5.3-codex');
    expect(validateConfig({...c, mode:'ask'},['codex-api'])).toContain('Guided');
  });
  it('requires actual generation and distinguishes sign-in, quota and model errors', () => {
    const data = {version:1, windows:true, states:{codex:'detected','codex-api':'detected',claude:'shim',agy:'invalid_path',opencode:'missing',local:'unverified'}};
    const info = parseDiscovery(data);
    expect(finding('codex-api',info,'agent_api_key').detail).toContain('Synod/OpenAI');
    expect(finding('codex-api',info,'agent_scratch_home').label).toBe('Unavailable');
    expect(finding('codex-api',info,'agent_isolation').label).toBe('Setup needed');
    expect(finding('codex-api',info).label).toBe('Detected');
    expect(finding('codex', info).label).toBe('Detected');
    expect(finding('codex', info, 'agent_login')).toMatchObject({label:'Setup needed'});
    expect(finding('codex', info, 'unverified' ).label).toBe('Availability unverified');
    expect(finding('codex', info, 'verified').label).toBe('Ready');
    expect(finding('codex', info, 'agent_quota').detail).toContain('Usage limit');
    expect(finding('codex', info, 'agent_model').detail).toContain('Model rejected');
    expect(finding('codex', info, 'available').label).toBe('Availability unverified');
    expect(finding('local',info).label).toBe('Availability unverified');
    expect(finding('agy',info).detail).toContain('SYNOD_AGY_EXE');
    expect(finding('claude',info).detail).toMatch(/shim/);
    expect(finding('opencode',info).label).toBe('Setup needed');
    expect(() => parseDiscovery({...data,states:{...data.states,codex:'ready'}})).toThrow();
  });

  it('separates Synod from provider reachability, metadata and completed generation', () => {
    const status = (model: string, state?: Parameters<typeof ConnectionStatus>[0]['status']) =>
      renderToStaticMarkup(<ConnectionStatus model={model} status={state} open={vi.fn()} />);
    expect(status('')).toContain('Setup');
    expect(status('')).toContain('Chat model · Not set');
    expect(status('model')).toContain('Chat model · Not checked');
    expect(status('model', 'reachable')).toContain('Provider reachable');
    expect(status('model', 'missing')).toContain('Model not listed');
    expect(status('model', 'available')).toContain('Model found');
    expect(status('model', 'responded')).toContain('Reply received');
    expect(status('model', 'unreachable')).toContain('Chat model · Unreachable');
  });

  it('reports only the evidence obtained without generation', () => {
    expect(modelFeedback({ status: 'reachable', models: [] }, 'model')).toMatch(/did not confirm/i);
    expect(modelFeedback({ status: 'available', models: ['model'] }, 'model')).toMatch(/lists this model/i);
    expect(modelFeedback({ status: 'missing', models: [] }, 'model')).toMatch(/does not list/i);
  });

  it('keeps manual entry and advanced settings separate without requesting credentials', () => {
    const provider = { configured: false, valid: true, streamRequested: true, reachability: 'unknown' } as const;
    const check = vi.fn();
    const chat: WebChat = {
      provider, inspect: async () => provider,
      preferences: { load: vi.fn(), save: vi.fn(), check },
      api: { get: vi.fn(), list: vi.fn(), create: vi.fn(), subscribe: vi.fn(), remove: vi.fn(),
        rename: vi.fn(), stop: vi.fn(), send: vi.fn() },
    };
    const html = renderToStaticMarkup(<ModelDialog selected="" chat={chat} checked={vi.fn()}
      save={vi.fn()} close={vi.fn()} />);
    const [main, advanced] = html.split('<details>');
    expect(main).toContain('Model ID');
    expect(main).toContain('OpenAI Codex');
    expect(main).toContain('Local server');
    expect(main).toContain('Test connection');
    expect(main).not.toMatch(/SYNOD_CHAT|11434|demo|sample project|password/i);
    expect(advanced).toContain('Advanced setup');
    expect(advanced).toContain('SYNOD_CHAT_URL');
    expect(advanced).toContain('SYNOD_CHAT_KEY');
    expect(check).not.toHaveBeenCalled();
    expect(chat.api.send).not.toHaveBeenCalled();
  });
});
