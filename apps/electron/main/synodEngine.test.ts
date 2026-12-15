import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  SynodEngineManager,
  buildApproveArgs,
  buildFixArgs,
  buildInitArgs,
  buildRunStreamArgs,
  buildRunsArgs,
  buildStatusArgs,
  createNdjsonLineParser,
  engineEnvironment,
  resolveSynodBinary,
} from './synodEngine';
import type { EngineEvent } from '@synod/shared/types/workflow';

describe('createNdjsonLineParser', () => {
  it('buffers partial JSON chunks across pushes and parses complete lines', () => {
    const events: EngineEvent[] = [];
    const malformed: Array<{ line: string; error: Error }> = [];

    const parser = createNdjsonLineParser<EngineEvent>({
      onEvent: (ev) => events.push(ev),
      onMalformedLine: (line, error) => malformed.push({ line, error }),
    });

    const line1 = JSON.stringify({
      type: 'step_started',
      timestamp: '2026-11-30T10:00:00Z',
      run_id: 'run-1',
      step_id: 'plan',
      role: { kind: 'planner' },
      runner: 'claude_cli',
      revision: 1,
    });
    const line2 = JSON.stringify({
      type: 'runner_chunk',
      timestamp: '2026-11-30T10:00:01Z',
      run_id: 'run-1',
      step_id: 'plan',
      stream: 'stdout',
      text: 'hello',
    });

    // Split line1 cleanly across two chunks
    const splitAt = Math.floor(line1.length / 2);
    parser.push(line1.slice(0, splitAt));
    expect(events).toHaveLength(0);

    // Finish line1 AND deliver all of line2 in the same chunk (CRLF + blank lines)
    parser.push(`${line1.slice(splitAt)}\r\n\n${line2}\n`);
    expect(events).toHaveLength(2);
    expect(events[0].type).toBe('step_started');
    expect(events[1].type).toBe('runner_chunk');
    expect(malformed).toHaveLength(0);
  });

  it('handles trailing line without newline on flush and survives malformed lines', () => {
    const events: EngineEvent[] = [];
    const malformed: string[] = [];

    const parser = createNdjsonLineParser<EngineEvent>({
      onEvent: (ev) => events.push(ev),
      onMalformedLine: (line) => malformed.push(line),
    });

    const validLine = JSON.stringify({
      type: 'step_failed',
      timestamp: '2026-11-30T10:00:02Z',
      run_id: 'run-1',
      step_id: 'verify',
      error: 'tests failed',
    });

    parser.push('{not valid json\n');
    expect(malformed).toEqual(['{not valid json']);
    expect(events).toHaveLength(0);

    // Push without trailing newline, then flush
    parser.push(Buffer.from(validLine, 'utf8'));
    expect(events).toHaveLength(0);
    parser.flush();
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('step_failed');
  });
});

describe('CLI argument builders', () => {
  it('builds runs and status args with optional db and filters', () => {
    expect(buildRunsArgs()).toEqual(['runs', '--json']);
    expect(buildRunsArgs(10, '/tmp/synod.db')).toEqual([
      '--db',
      '/tmp/synod.db',
      'runs',
      '--limit',
      '10',
      '--json',
    ]);

    expect(buildStatusArgs()).toEqual(['status', '--json']);
    expect(buildStatusArgs('run-42', '/tmp/synod.db')).toEqual([
      '--db',
      '/tmp/synod.db',
      'status',
      '--run-id',
      'run-42',
      '--json',
    ]);
  });

  it('builds init args including mixed per-step runners and dagFile', () => {
    expect(
      buildInitArgs({
        goal: 'Ship feature',
        repo: '/repo',
        runner: 'codex',
        planRunner: 'claude',
        implementRunner: 'codex_cli',
        verifyRunner: 'claude_cli',
        model: 'gpt-5.4',
        maxConcurrency: 2,
        maxRetries: 3,
        verifyCmd: 'npm test',
        dagFile: '/repo/dag.json',
        dbPath: '/tmp/synod.db',
      }),
    ).toEqual([
      '--db',
      '/tmp/synod.db',
      'init',
      '--goal',
      'Ship feature',
      '--repo',
      '/repo',
      '--runner',
      'codex',
      '--plan-runner',
      'claude',
      '--implement-runner',
      'codex_cli',
      '--verify-runner',
      'claude_cli',
      '--model',
      'gpt-5.4',
      '--max-concurrency',
      '2',
      '--max-retries',
      '3',
      '--verify-cmd',
      'npm test',
      '--dag-file',
      '/repo/dag.json',
      '--json',
    ]);
  });

  it('forwards clipboard runners for the default and each step', () => {
    expect(
      buildInitArgs({
        goal: 'Review in the browser',
        runner: 'clipboard',
        planRunner: 'clipboard',
        implementRunner: 'clipboard',
        verifyRunner: 'clipboard',
      }),
    ).toEqual([
      'init',
      '--goal',
      'Review in the browser',
      '--runner',
      'clipboard',
      '--plan-runner',
      'clipboard',
      '--implement-runner',
      'clipboard',
      '--verify-runner',
      'clipboard',
      '--json',
    ]);
  });

  it('builds run args with automatic execution and a turn limit', () => {
    expect(buildRunStreamArgs({ auto: true, maxTurns: 6 })).toEqual([
      'run',
      '--auto',
      '--max-turns',
      '6',
      '--stream-json',
    ]);
  });

  it('omits automatic execution and turn limit flags when unset or disabled', () => {
    expect(buildRunStreamArgs({})).toEqual(['run', '--stream-json']);
    expect(buildRunStreamArgs({ auto: false })).toEqual(['run', '--stream-json']);
  });

  it.each([0, -1, Number.NaN])('omits a non-positive or invalid turn limit (%s)', (maxTurns) => {
    expect(buildRunStreamArgs({ maxTurns })).toEqual(['run', '--stream-json']);
  });

  it('builds approve, fix, and run --stream-json args', () => {
    expect(buildApproveArgs('plan')).toEqual(['approve', '--step', 'plan', '--json']);
    expect(buildApproveArgs('plan', 'run-1', '/tmp/synod.db')).toEqual([
      '--db',
      '/tmp/synod.db',
      'approve',
      '--step',
      'plan',
      '--run',
      'run-1',
      '--json',
    ]);

    expect(buildFixArgs('implement', 'Fix bug', 'run-1')).toEqual([
      'fix',
      '--step',
      'implement',
      '--reason',
      'Fix bug',
      '--run-id',
      'run-1',
      '--json',
    ]);

    expect(
      buildRunStreamArgs({
        runId: 'run-1',
        step: 'implement',
        directive: 'Keep minimal',
        auto: true,
        dbPath: '/tmp/synod.db',
      }),
    ).toEqual([
      '--db',
      '/tmp/synod.db',
      'run',
      '--run-id',
      'run-1',
      '--step',
      'implement',
      '--directive',
      'Keep minimal',
      '--auto',
      '--stream-json',
    ]);
  });
});

describe('resolveSynodBinary', () => {
  it('prefers SYNOD_BIN env var, then target/debug or target/release, then PATH', () => {
    expect(resolveSynodBinary(['/repo'], { SYNOD_BIN: '/custom/synod' }, () => false, 'linux')).toBe(
      path.resolve('/custom/synod'),
    );

    const debugPath = path.resolve('/repo/engine/target/debug/synod');
    expect(
      resolveSynodBinary(['/repo'], {}, (p) => p === debugPath, 'linux'),
    ).toBe(debugPath);

    const releasePath = path.resolve('/repo/engine/target/release/synod');
    expect(
      resolveSynodBinary(['/repo'], {}, (p) => p === releasePath, 'linux'),
    ).toBe(releasePath);

    expect(resolveSynodBinary(['/repo'], {}, () => false, 'linux')).toBe('synod');
  });
});

describe('SynodEngineManager streaming lifecycle', () => {
  it('streams NDJSON events from child process and supports cancel()', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synod-ipc-test-'));
    const previousCwd = process.cwd();
    fs.writeFileSync(path.join(tmpDir,'run'), `
      console.log(JSON.stringify({type:'step_started',timestamp:'2026-11-30T10:00:00Z',run_id:'r1',step_id:'plan',role:{kind:'planner'},runner:'claude_cli',revision:1}));
      setTimeout(() => {}, 5000);
    `);
    process.chdir(tmpDir);
    const prevSynodBin = process.env.SYNOD_BIN;
    process.env.SYNOD_BIN = process.execPath;
    try {
      const manager = new SynodEngineManager();
      const seen: EngineEvent[] = [];

      const endResult = await new Promise<{ streamId: string; exitCode: number | null; error?: string }>(
        (resolve) => {
          const { streamId } = manager.startRun(
            { runId: 'r1' },
            {
              onEvent: (_sid, ev) => {
                seen.push(ev);
                expect(manager.activeRunCount()).toBe(1);
                expect(manager.cancel(streamId)).toBe(true);
                expect(manager.cancel(streamId)).toBe(false);
              },
              onStreamEnd: (sid, exitCode, error) => {
                resolve({ streamId: sid, exitCode, error });
              },
            },
          );
        },
      );

      expect(seen).toHaveLength(1);
      expect(seen[0].type).toBe('step_started');
      expect(endResult.error).toBe('Cancelled by user');
      expect(manager.activeRunCount()).toBe(0);
    } finally {
      process.chdir(previousCwd);
      if (prevSynodBin === undefined) {
        delete process.env.SYNOD_BIN;
      } else {
        process.env.SYNOD_BIN = prevSynodBin;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

it('decodes Unicode split at every byte, including an unterminated final record', () => {
  const result: unknown[] = [];
  const parser = createNdjsonLineParser({ onEvent: event => result.push(event) });
  for (const byte of Buffer.from('{"text":"漢😺é"}\r\n{"text":"🪴"}')) parser.push(Buffer.from([byte]));
  parser.flush();
  expect(result).toEqual([{ text: '漢😺é' }, { text: '🪴' }]);
});

it('finds the packaged executable outside the asar archive', () => {
  const bin = path.resolve('/resources/bin/synod');
  expect(resolveSynodBinary([], {}, name => name === bin, 'linux', '/resources')).toBe(bin);
});

it('resolves relative repo and DAG arguments from the same invocation directory', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'synod-args-'));
  const previousCwd = process.cwd();
  const previous = process.env.SYNOD_BIN;
  try {
    process.chdir(tmp);
    fs.writeFileSync('init', 'console.log(JSON.stringify(process.cwd()))');
    process.env.SYNOD_BIN = process.execPath;
    const result = await new SynodEngineManager().initRun({goal: 'test', repo: 'project', dagFile: 'plan.json'});
    expect(result).toBe(process.cwd());
  } finally {
    process.chdir(previousCwd);
    if (previous === undefined) delete process.env.SYNOD_BIN;
    else process.env.SYNOD_BIN = previous;
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

it.skipIf(process.platform === 'win32')('escalates to SIGKILL when a cancelled child ignores SIGTERM', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synod-sigkill-'));
  const mockBin = path.join(tmpDir, 'mock-synod');
  const prevSynodBin = process.env.SYNOD_BIN;

  try {
    fs.writeFileSync(
      mockBin,
      [
        '#!/usr/bin/env bash',
        'trap "" SIGTERM',
        'echo \'{"type":"step_started","timestamp":"2026-11-30T10:00:00Z","run_id":"r1","step_id":"s1","role":{"kind":"planner"},"runner":"codex_cli","revision":1}\'',
        'sleep 30',
      ].join('\n'),
      { mode: 0o755 },
    );
    process.env.SYNOD_BIN = mockBin;

    const manager = new SynodEngineManager();
    let resolveEnd!: (res: { exitCode: number | null; error?: string }) => void;
    const ended = new Promise<{ exitCode: number | null; error?: string }>((resolve) => {
      resolveEnd = resolve;
    });

    const { streamId } = manager.startRun(
      { runId: 'r1' },
      {
        onEvent: () => {
          manager.cancel(streamId);
        },
        onStreamEnd: (_sid, exitCode, error) => {
          resolveEnd({ exitCode, error });
        },
      },
    );

    const endResult = await ended;
    expect(endResult.error).toBe('Cancelled by user');
    expect(manager.activeRunCount()).toBe(0);
  } finally {
    if (prevSynodBin === undefined) delete process.env.SYNOD_BIN;
    else process.env.SYNOD_BIN = prevSynodBin;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}, 10000);

it.skipIf(process.platform === 'win32')('retains Wayland session settings and finds user installations with a minimal desktop PATH', () => {
  const env = engineEnvironment({HOME: '/home/test', PATH: '/usr/bin', WAYLAND_DISPLAY: 'wayland-1', XDG_RUNTIME_DIR: '/run/user/1000'});
  expect(env.PATH?.split(':').slice(0, 3)).toEqual(['/usr/bin', '/home/test/.local/bin', '/home/test/.cargo/bin']);
  expect(env.WAYLAND_DISPLAY).toBe('wayland-1');
  expect(env.XDG_RUNTIME_DIR).toBe('/run/user/1000');
  expect(resolveSynodBinary([], { SYNOD_BIN: './bin/synod' })).toBe(path.resolve('bin/synod'));
});

it.skipIf(process.platform === 'win32')('waits for a descendant holding stdout after the cancelled group leader exits', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synod-group-'));
  const bin = path.join(dir, 'runner');
  const previous = process.env.SYNOD_BIN;
  const manager = new SynodEngineManager();
  try {
    // The leader exits on TERM. Its child ignores TERM and holds the output pipe.
    fs.writeFileSync(bin, '#!/bin/sh\n(trap "" TERM; echo \'{}\'; exec sleep 12) &\nwait\n', {mode: 0o700});
    process.env.SYNOD_BIN = bin;
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    let ended = false;
    manager.startRun({}, { onEvent: started, onStreamEnd: () => { ended = true; } });
    await ready;
    const cancellation = manager.cancelAll();
    expect(manager.activeRunCount()).toBe(1);
    await Promise.all([cancellation, manager.cancelAll()]);
    expect(ended).toBe(true);
    expect(manager.activeRunCount()).toBe(0);
  } finally {
    if (previous === undefined) delete process.env.SYNOD_BIN;
    else process.env.SYNOD_BIN = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 7000);

it('keeps leading hyphens inside literal CLI values',()=>{
  expect(buildInitArgs({goal:'- first task'})).toContain('--goal=- first task');
  expect(buildFixArgs('-id','--reason')).toEqual(['fix','--step=-id','--reason=--reason','--json']);
  expect(buildRunStreamArgs({directive:'- item'})).toContain('--directive=- item');
});
