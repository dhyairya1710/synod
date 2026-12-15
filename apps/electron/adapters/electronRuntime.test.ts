import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config, Configuration } from '@synod/shared/contracts/runtime';
import { subscribeWorkflow } from '@synod/shared/contracts/subscriptions';
import type { ISynodAPI } from '@synod/shared/types/workflow';
import { routes, type Request } from '@synod/shared/workflows/boss';
import type { IElectronAPI } from '../preload/bridge';
import { bootstrapDesktop, createDesktopConnection, type DesktopConnection } from './createDesktopConnection';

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

function ready(result: DesktopConnection) {
  if (result.state !== 'ready') throw Error('Expected a ready desktop runtime');
  return result.runtime;
}

function connect(bridge: IElectronAPI) {
  return ready(createDesktopConnection({ desktop: true, bridge }));
}

function load(config: Configuration) {
  return new Promise<Config>((resolve, reject) => config.load(resolve, () => reject(Error('locked'))));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('desktop runtime selection', () => {
  it('binds both real services to one desktop bridge without subscribing', () => {
    const bridge = desktop();
    const runtime = connect(bridge);
    expect(runtime.kind).toBe('electron');
    expect(runtime.boss).toBe(bridge.boss);
    expect(runtime.workflows).toBe(bridge.synod);
    expect(bridge.synod.onEvent).not.toHaveBeenCalled();
    expect(runtime.initialEvents).toBeUndefined();
  });

  it('fails closed when desktop intent survives a missing preload', () => {
    vi.stubGlobal('window', { location: { hash: '#synod-desktop', search: '?runtime=demo' } });
    expect(bootstrapDesktop()).toEqual({ kind: 'electron', state: 'error' });
    expect(createDesktopConnection({ desktop: true })).toEqual({ kind: 'electron', state: 'error' });
  });

  it.each(['boss', 'synod', 'saveConfig', 'modelOrigin', 'resizeTerminal'])(
    'rejects a bridge missing %s',
    (key) => {
      const bridge = desktop();
      Reflect.deleteProperty(bridge, key);
      expect(createDesktopConnection({ desktop: true, bridge })).toEqual({ kind: 'electron', state: 'error' });
    },
  );

  it('rejects incomplete nested services and sanitizes initialization exceptions', () => {
    const bridge = desktop();
    Reflect.deleteProperty(bridge.synod, 'onStreamEnd');
    expect(createDesktopConnection({ desktop: true, bridge })).toEqual({ kind: 'electron', state: 'error' });
    expect(
      createDesktopConnection({
        desktop: true,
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
    expect(createDesktopConnection({ desktop: true, bridge: broken })).toEqual({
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

describe('desktop configuration ownership', () => {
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
