import { afterEach, describe, expect, it, vi } from 'vitest';
import { subscribeWorkflow } from '@synod/shared/contracts/subscriptions';
import { routes } from '@synod/shared/workflows/boss';
import { persistRoutes, readRoutes } from '@synod/shared/utils/setup';
import { demoRuntime } from '@synod/demo/adapters/demoRuntime';
import type { Connection } from './connection';
import { bootstrap, createRuntime } from './createRuntime';

const browser = { desktop: false, demo: false };

function ready(result: Connection) {
  if (result.state !== 'ready') throw Error('Expected a ready runtime');
  return result.runtime;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('web runtime selection', () => {
  it('fails closed on desktop markers or unexpected injected desktop bridges without consulting web or demo', () => {
    const access = vi.fn();
    expect(
      createRuntime({
        desktop: true,
        demo: true,
        get web() {
          return access();
        },
      }),
    ).toEqual({ state: 'error', kind: 'electron' });

    expect(
      createRuntime({
        ...browser,
        demo: true,
        bridge: { boss: {} },
        get web() {
          return access();
        },
      }),
    ).toEqual({ state: 'error', kind: 'electron' });

    expect(
      createRuntime({
        ...browser,
        get bridge() {
          throw Error('private detail');
        },
      }),
    ).toEqual({ state: 'error', kind: 'electron' });

    expect(access).not.toHaveBeenCalled();
  });

  it('keeps ordinary browser launches unavailable regardless of query parameters', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('window', { location: { hash: '', search: '?demo=1&runtime=electron' } });
    expect(bootstrap()).toEqual({ kind: 'web', state: 'unavailable' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails closed when desktop intent survives in a browser launch', () => {
    vi.stubGlobal('window', { location: { hash: '#synod-desktop', search: '?runtime=demo' } });
    expect(bootstrap()).toEqual({ kind: 'electron', state: 'error' });
    expect(createRuntime({ desktop: true, demo: true })).toEqual({ kind: 'electron', state: 'error' });
  });
  it('does not attach demo runtime in browser bootstrap even if demo flag is passed without factory', () => {
    expect(createRuntime({ desktop: false, demo: true })).toEqual({
      kind: 'web',
      state: 'unavailable',
    });
  });
});

describe('explicit demo runtime', () => {
  it('cannot acquire native services or call providers even with a direct route', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const r = ready(createRuntime({ ...browser, demo: true, readyFactory: demoRuntime }));
    expect(r.kind).toBe('demo');
    expect(r.terminal).toBeUndefined();
    expect(r.controls).toBeUndefined();
    expect(r.clipboardHandoff).toBe(false);
    expect(r.discover).toBeUndefined();
    expect(r.chooseFolder).toBeUndefined();
    const result = await r.boss.request({
      action: 'ask',
      goal: 'Fix notes',
      models: { ...routes, triage_grill: '@codex' },
    });
    expect(result.questions).toHaveLength(5);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps demo preferences and model choices isolated from desktop storage keys', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => values.get(k),
      setItem: (k: string, v: string) => values.set(k, v),
    });
    const demo = ready(createRuntime({ ...browser, demo: true, readyFactory: demoRuntime }));
    persistRoutes({ ...routes, plan: 'desktop' });
    persistRoutes(routes, true);
    expect(readRoutes().plan).toBe('desktop');
    expect(readRoutes(true)).toEqual(routes);
    await new Promise<void>((resolve, reject) =>
      demo.config.load(
        () => resolve(),
        () => reject(Error('locked')),
      ),
    );
    await demo.config.save({ default_repo_path: 'demo' });
    const loaded = await new Promise((resolve, reject) =>
      demo.config.load(resolve, () => reject(Error('locked'))),
    );
    expect(loaded).toEqual({ default_repo_path: 'demo' });
  });

  it('streams simulated events and resets workflow history on a fresh launch', async () => {
    vi.useFakeTimers();
    const demo = () => ready(createRuntime({ ...browser, demo: true, readyFactory: demoRuntime }));
    const r = demo();
    expect(r.initialEvents?.('preview-audit')).toHaveLength(15);
    const run = await r.workflows.initRun({ goal: 'Synthetic' });
    const event = vi.fn(),
      end = vi.fn();
    const off = subscribeWorkflow(r.workflows, event, end);
    const { streamId } = await r.workflows.startRun({ runId: run.id });
    await vi.runAllTimersAsync();
    expect(event).toHaveBeenCalled();
    expect(end).toHaveBeenCalledWith(expect.objectContaining({ streamId, exitCode: 0 }));
    off();
    expect(await demo().workflows.listRuns()).toHaveLength(3);
  });

  it('provides isolated in-memory conversation only in explicit demo mode without network calls', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const r = ready(createRuntime({ ...browser, demo: true, readyFactory: demoRuntime }));
    expect(r.conversation).toBeDefined();
    const conv = await r.conversation!.create();
    const reply = await r.conversation!.send({
      conversationId: conv.id,
      content: 'Hi Boss!',
      model: 'gpt-4o',
      requestId: 'demo-req-1',
    });
    expect(reply.messages).toHaveLength(2);
    expect(reply.messages[1].content).toContain('Demo preview');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Non-demo web launch remains unavailable and never falls back to demo conversation
    expect(createRuntime({ desktop: false, demo: false })).toEqual({
      kind: 'web',
      state: 'unavailable',
    });
  });
});
