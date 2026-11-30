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
  resolveSynodBinary,
} from './synodEngine';
import type { EngineEvent } from '../src/types';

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
      '/custom/synod',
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
    const mockBin = path.join(tmpDir, 'mock-synod.sh');
    fs.writeFileSync(
      mockBin,
      `#!/usr/bin/env bash
echo '{"type":"step_started","timestamp":"2026-11-30T10:00:00Z","run_id":"r1","step_id":"plan","role":{"kind":"planner"},"runner":"claude_cli","revision":1}'
sleep 5
`,
      { mode: 0o755 },
    );

    const prevSynodBin = process.env.SYNOD_BIN;
    process.env.SYNOD_BIN = mockBin;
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
      if (prevSynodBin === undefined) {
        delete process.env.SYNOD_BIN;
      } else {
        process.env.SYNOD_BIN = prevSynodBin;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
