import { afterEach, describe, expect, it, vi } from 'vitest';
import { routes, type Request } from '@synod/shared/workflows/boss';
import type { IElectronAPI, ISynodAPI } from '@synod/shared/types/workflow';
import { persistRoutes, readRoutes } from '@synod/shared/utils/setup';
import { bootstrap, createRuntime } from './createRuntime';
import { subscribeWorkflow } from '@synod/shared/contracts/subscriptions';
import type { Config, Configuration } from '@synod/shared/contracts/runtime';
import type { Connection } from './connection';

function desktop() {
  return {
    platform: 'darwin',
    boss: {
      request: vi.fn().mockResolvedValue({ greeting: 'Hello' }),
      list: vi.fn().mockResolvedValue([]),
      stop: vi.fn().mockResolvedValue(undefined),
    },
    synod: {
      listRuns: vi.fn(),
      getStatus: vi.fn(),
      initRun: vi.fn(),
      approveStep: vi.fn(),
      fixStep: vi.fn(),
      steerStep: vi.fn(),
      startRun: vi.fn(),
      cancelRun: vi.fn().mockResolvedValue(false),
      onEvent: vi.fn<ISynodAPI['onEvent']>(),
      onStreamEnd: vi.fn<ISynodAPI['onStreamEnd']>(),
    },
    getConfig: vi.fn<IElectronAPI['getConfig']>().mockResolvedValue({ default_repo_path: 'work' }),
    saveConfig: vi.fn().mockResolvedValue(true),
    installedAgents: vi.fn().mockResolvedValue(['codex']),
    modelOrigin: vi.fn().mockResolvedValue('local'),
    openProjectFolder: vi.fn().mockResolvedValue('workspace'),
    createTerminal: vi.fn(),
    writeTerminal: vi.fn(),
    resizeTerminal: vi.fn(),
    killTerminal: vi.fn(),
    onTerminalData: vi.fn(),
    windowMinimize: vi.fn(),
    windowMaximize: vi.fn(),
    windowClose: vi.fn(),
  } satisfies IElectronAPI;
}
const browser = { desktop: false, demo: false };
function ready(result: Connection) {
  if (result.state !== 'ready') throw Error('Expected a ready runtime');
  return result.runtime;
}
function connect(bridge: IElectronAPI) {
  return ready(createRuntime({ desktop: true, demo: false, bridge }));
}
function load(config: Configuration) {
  return new Promise<Config>((resolve, reject) => config.load(resolve, () => reject(Error('locked'))));
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('runtime selection', () => {
  it('never inspects browser transport for desktop, failed preload or explicit demo', () => {
    const access = vi.fn();
    const launch = {
      ...browser,
      get web() { return access(); },
    };
    expect(ready(createRuntime({ ...browser, bridge: desktop(), get web() { return access(); } })).kind)
      .toBe('electron');
    launch.desktop = true;
    expect(createRuntime(launch)).toEqual({ state: 'error', kind: 'electron' });
    launch.desktop = false;
    launch.demo = true;
    expect(ready(createRuntime(launch)).kind).toBe('demo');
    expect(access).not.toHaveBeenCalled();
  });

  it('binds both real services to one desktop bridge without subscribing', () => {
    const bridge = desktop();
    const runtime = connect(bridge);
    expect(runtime.kind).toBe('electron');
    expect(runtime.boss).toBe(bridge.boss);
    expect(runtime.workflows).toBe(bridge.synod);
    expect(bridge.synod.onEvent).not.toHaveBeenCalled();
    expect(runtime.initialEvents).toBeUndefined();
  });

  it('honors desktop intent even in demo builds', () => {
    const bridge = desktop();
    const runtime = ready(createRuntime({ desktop: true, demo: true, bridge }));
    expect(runtime.kind).toBe('electron');
    expect(runtime.workflows).toBe(bridge.synod);
  });

  it('keeps ordinary browser launches unavailable regardless of query parameters', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('window', { location: { hash: '', search: '?demo=1&runtime=electron' } });
    expect(bootstrap()).toEqual({ kind: 'web', state: 'unavailable' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails closed when desktop intent survives a missing preload', () => {
    vi.stubGlobal('window', { location: { hash: '#synod-desktop', search: '?runtime=demo' } });
    expect(bootstrap()).toEqual({ kind: 'electron', state: 'error' });
    expect(createRuntime({ desktop: true, demo: true })).toEqual({ kind: 'electron', state: 'error' });
  });

  it.each(['boss', 'synod', 'saveConfig', 'modelOrigin', 'resizeTerminal'])(
    'rejects a bridge missing %s',
    (key) => {
      const bridge = desktop();
      Reflect.deleteProperty(bridge, key);
      expect(createRuntime({ ...browser, bridge })).toEqual({ kind: 'electron', state: 'error' });
    },
  );

  it('rejects incomplete nested services and sanitizes initialization exceptions', () => {
    const bridge = desktop();
    Reflect.deleteProperty(bridge.synod, 'onStreamEnd');
    expect(createRuntime({ ...browser, bridge })).toEqual({ kind: 'electron', state: 'error' });
    expect(
      createRuntime({
        ...browser,
        get bridge(): IElectronAPI {
          throw Error('private detail');
        },
      }),
    ).toEqual({ kind: 'electron', state: 'error' });
  });
});

describe('desktop delegation', () => {
  it('preserves Boss requests, results, list, stop and rejections', async () => {
    const bridge = desktop();
    const { boss } = connect(bridge);
    const input: Request = { action: 'ask', goal: 'Hello', models: routes };
    expect(await boss.request(input)).toEqual({ greeting: 'Hello' });
    expect(bridge.boss.request).toHaveBeenCalledWith(input);
    expect(await boss.list()).toEqual([]);
    await boss.stop();
    expect(bridge.boss.stop).toHaveBeenCalledOnce();
    bridge.boss.request.mockRejectedValueOnce(Error('stale'));
    await expect(boss.request(input)).rejects.toThrow('stale');
  });

  it('passes workflow arguments and cancellation outcomes through unchanged', async () => {
    const bridge = desktop();
    const { workflows } = connect(bridge);
    await workflows.listRuns(50);
    await workflows.getStatus('run');
    await workflows.approveStep('plan', 'run');
    await workflows.fixStep('build', 'reason', 'run');
    await workflows.steerStep('build', 'directive', 'run');
    await workflows.startRun({ runId: 'run', auto: true, maxTurns: 6 });
    expect(await workflows.cancelRun('job')).toBe(false);
    expect(bridge.synod.listRuns).toHaveBeenCalledWith(50);
    expect(bridge.synod.getStatus).toHaveBeenCalledWith('run');
    expect(bridge.synod.approveStep).toHaveBeenCalledWith('plan', 'run');
    expect(bridge.synod.fixStep).toHaveBeenCalledWith('build', 'reason', 'run');
    expect(bridge.synod.steerStep).toHaveBeenCalledWith('build', 'directive', 'run');
    expect(bridge.synod.startRun).toHaveBeenCalledWith({ runId: 'run', auto: true, maxTurns: 6 });
    expect(bridge.synod.cancelRun).toHaveBeenCalledWith('job');
    bridge.synod.initRun.mockRejectedValueOnce(Error('Interview required'));
    await expect(workflows.initRun({ goal: 'goal' })).rejects.toThrow('Interview required');
  });

  it('forwards discovery, folder, terminal and window calls', async () => {
    const bridge = desktop();
    const r = connect(bridge);
    expect(r.clipboardHandoff).toBe(true);
    expect(r.modifierKey).toBe('⌘');
    expect(await r.discover?.()).toEqual({ installed: ['codex'], origin: 'local' });
    expect(await r.chooseFolder?.()).toBe('workspace');
    r.terminal?.create('tab', 'work');
    r.terminal?.write('tab', 'input');
    r.terminal?.resize('tab', 80, 24);
    r.terminal?.kill('tab');
    await r.controls?.close();
    expect(bridge.createTerminal).toHaveBeenCalledWith('tab', 'work');
    expect(bridge.writeTerminal).toHaveBeenCalledWith('tab', 'input');
    expect(bridge.resizeTerminal).toHaveBeenCalledWith('tab', 80, 24);
    expect(bridge.killTerminal).toHaveBeenCalledWith('tab');
    expect(bridge.windowClose).toHaveBeenCalledOnce();
  });

  it('allows whole optional capability groups to be absent', () => {
    const bridge = desktop();
    for (const key of Object.keys(bridge).filter((key) => /Terminal|^window|^openProjectFolder/.test(key)))
      Reflect.deleteProperty(bridge, key);
    const r = connect(bridge);
    expect(r.terminal).toBeUndefined();
    expect(r.controls).toBeUndefined();
    expect(r.chooseFolder).toBeUndefined();
    expect(r.conversation).toBeUndefined();
  });

  it('exposes complete optional conversation bridge and rejects incomplete conversation bridge', () => {
    const bridge: IElectronAPI = {
      ...desktop(),
      conversation: {
        list: vi.fn(),
        create: vi.fn(),
        get: vi.fn(),
        send: vi.fn(),
        stop: vi.fn(),
        rename: vi.fn(),
        remove: vi.fn(),
        subscribe: vi.fn(),
      },
    };
    const r = connect(bridge);
    expect(r.conversation).toBe(bridge.conversation);

    const broken: IElectronAPI = {
      ...desktop(),
      conversation: {
        ...bridge.conversation!,
        subscribe: undefined as unknown as NonNullable<IElectronAPI['conversation']>['subscribe'],
      },
    };
    expect(createRuntime({ desktop: true, demo: false, bridge: broken })).toEqual({
      kind: 'electron',
      state: 'error',
    });
  });

  it('owns one event pair per mount and ignores late callbacks after cleanup', () => {
    const bridge = desktop();
    const off = vi.fn(),
      done = vi.fn(),
      event = vi.fn(),
      end = vi.fn();
    bridge.synod.onEvent.mockReturnValue(off);
    bridge.synod.onStreamEnd.mockReturnValue(done);
    const first = subscribeWorkflow(connect(bridge).workflows, event, end);
    first();
    first();
    const last = subscribeWorkflow(connect(bridge).workflows, event, end);
    for (const [fn] of bridge.synod.onEvent.mock.calls)
      fn({
        streamId: 'stream',
        event: {
          type: 'runner_chunk',
          timestamp: 'now',
          run_id: 'run',
          step_id: 'step',
          stream: 'stdout',
          text: 'line',
        },
      });
    for (const [fn] of bridge.synod.onStreamEnd.mock.calls) fn({ streamId: 'stream', exitCode: 0 });
    expect(event).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledOnce();
    last();
    expect(off).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledTimes(2);
  });

  it('releases the first subscription if the second fails', () => {
    const bridge = desktop(),
      off = vi.fn();
    bridge.synod.onEvent.mockReturnValue(off);
    bridge.synod.onStreamEnd.mockImplementation(() => {
      throw Error('offline');
    });
    expect(() => subscribeWorkflow(connect(bridge).workflows, vi.fn(), vi.fn())).toThrow('offline');
    expect(off).toHaveBeenCalledOnce();
  });
});

describe('configuration ownership', () => {
  it('requires a successful read and propagates refused saves', async () => {
    const bridge = desktop(),
      { config } = connect(bridge);
    await expect(config.save({})).rejects.toThrow('unavailable');
    expect(await load(config)).toEqual({ default_repo_path: 'work' });
    expect(await config.save({ default_repo_path: 'changed' })).toBe('saved');
    expect(bridge.saveConfig).toHaveBeenCalledWith({ default_repo_path: 'changed' });
    bridge.saveConfig.mockResolvedValueOnce(false);
    await expect(config.save({})).rejects.toThrow('Could not save');
  });

  it('ignores an old result after remount and revokes writes on cleanup', async () => {
    const bridge = desktop(),
      { config } = connect(bridge);
    let resolve!: (values: Config) => void;
    const first = new Promise<Config>((done) => {
      resolve = done;
    });
    bridge.getConfig.mockReturnValueOnce(first);
    const stale = vi.fn(),
      latest = vi.fn();
    const dispose = config.load(stale, stale);
    await Promise.resolve();
    dispose();
    const release = config.load(latest, stale);
    await vi.waitFor(() => expect(latest).toHaveBeenCalledWith({ default_repo_path: 'work' }));
    resolve({ default_repo_path: 'stale' });
    await first;
    await Promise.resolve();
    expect(stale).not.toHaveBeenCalled();
    release();
    await expect(config.save({})).rejects.toThrow();
    expect(bridge.saveConfig).not.toHaveBeenCalled();
  });

  it('locks saves on malformed preload data', async () => {
    const bridge = desktop(),
      { config } = connect(bridge);
    const values = {};
    Reflect.set(values, 'default_repo_path', 123);
    bridge.getConfig.mockResolvedValueOnce(values);
    await expect(load(config)).rejects.toThrow('locked');
    await expect(config.save({})).rejects.toThrow('unavailable');
    expect(bridge.saveConfig).not.toHaveBeenCalled();
  });

  it('never writes defaults when a later read fails', async () => {
    const bridge = desktop(),
      { config } = connect(bridge);
    await load(config);
    bridge.getConfig.mockRejectedValueOnce(Error('locked'));
    await expect(load(config)).rejects.toThrow('locked');
    await expect(config.save({})).rejects.toThrow('unavailable');
    expect(bridge.saveConfig).not.toHaveBeenCalled();
  });
});

describe('explicit demo', () => {
  it('cannot acquire native services or call providers even with a direct route', async () => {
    const fetch = vi.fn(),
      bridge = desktop(),
      access = vi.fn(() => bridge);
    vi.stubGlobal('fetch', fetch);
    const r = ready(
      createRuntime({
        ...browser,
        demo: true,
        get bridge() {
          return access();
        },
      }),
    );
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
    expect(access).not.toHaveBeenCalled();
  });

  it('keeps preferences and model choices isolated from desktop', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => values.get(k),
      setItem: (k: string, v: string) => values.set(k, v),
    });
    const bridge = desktop();
    const demo = ready(createRuntime({ ...browser, demo: true, bridge }));
    persistRoutes({ ...routes, plan: 'desktop' });
    persistRoutes(routes, true);
    expect(readRoutes().plan).toBe('desktop');
    expect(readRoutes(true)).toEqual(routes);
    await load(demo.config);
    await demo.config.save({ default_repo_path: 'demo' });
    expect(await load(demo.config)).toEqual({ default_repo_path: 'demo' });
    expect(bridge.saveConfig).not.toHaveBeenCalled();
    expect(bridge.getConfig).not.toHaveBeenCalled();
  });

  it('streams simulated events and resets workflow history on a fresh launch', async () => {
    vi.useFakeTimers();
    const demo = () => ready(createRuntime({ ...browser, demo: true }));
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
    const r = ready(createRuntime({ ...browser, demo: true }));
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
