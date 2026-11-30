import fs from 'fs';
import path from 'path';
import { execFile, spawn, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import type {
  EngineEvent,
  SynodInitOptions,
  SynodRunOptions,
  SynodRunSummary,
  SynodWorkflowRun,
} from '../src/types';

export interface NdjsonParserHandlers<T = EngineEvent> {
  onEvent: (event: T) => void;
  onMalformedLine?: (line: string, error: Error) => void;
}

export interface NdjsonLineParser {
  push: (chunk: string | Buffer) => void;
  flush: () => void;
}

/**
 * Buffers partial UTF-8 chunks across stdout `data` events, splits on `\n`,
 * parses valid JSON lines, and reports malformed lines without aborting the stream.
 */
export function createNdjsonLineParser<T = EngineEvent>(
  handlers: NdjsonParserHandlers<T>,
): NdjsonLineParser {
  let buffer = '';

  const processLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as T;
      handlers.onEvent(parsed);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      handlers.onMalformedLine?.(trimmed, error);
    }
  };

  return {
    push(chunk: string | Buffer) {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      buffer = buffer.replace(/\r\n/g, '\n');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
      }
    },
    flush() {
      const remaining = buffer;
      buffer = '';
      if (remaining.trim()) {
        processLine(remaining);
      }
    },
  };
}

/**
 * Resolves the `synod` CLI binary path:
 * 1. `env.SYNOD_BIN`
 * 2. `engine/target/debug/synod` or `engine/target/release/synod` under `searchRoots`
 * 3. `synod` on `PATH`
 */
export function resolveSynodBinary(
  searchRoots: string[] = [process.cwd()],
  env: NodeJS.ProcessEnv = process.env,
  existsSync: (filePath: string) => boolean = fs.existsSync,
  platform: NodeJS.Platform = process.platform,
): string {
  const override = env.SYNOD_BIN?.trim();
  if (override) {
    return override;
  }

  const exeName = platform === 'win32' ? 'synod.exe' : 'synod';
  const seenRoots = new Set<string>();

  for (const rawRoot of searchRoots) {
    if (!rawRoot) continue;
    const root = path.resolve(rawRoot);
    if (seenRoots.has(root)) continue;
    seenRoots.add(root);

    for (const profile of ['debug', 'release']) {
      const candidate = path.join(root, 'engine', 'target', profile, exeName);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return exeName;
}

function withGlobalDb(dbPath: string | undefined, args: string[]): string[] {
  return dbPath ? ['--db', dbPath, ...args] : args;
}

function pushOpt(args: string[], flag: string, value: string | number | undefined): void {
  if (value !== undefined && value !== '') {
    args.push(flag, String(value));
  }
}

export function buildRunsArgs(limit?: number, dbPath?: string): string[] {
  const args = ['runs'];
  pushOpt(args, '--limit', limit);
  args.push('--json');
  return withGlobalDb(dbPath, args);
}

export function buildStatusArgs(runId?: string, dbPath?: string): string[] {
  const args = ['status'];
  pushOpt(args, '--run-id', runId);
  args.push('--json');
  return withGlobalDb(dbPath, args);
}

export function buildInitArgs(options: SynodInitOptions): string[] {
  const args = ['init', '--goal', options.goal];
  pushOpt(args, '--repo', options.repo);
  pushOpt(args, '--runner', options.runner);
  pushOpt(args, '--plan-runner', options.planRunner);
  pushOpt(args, '--implement-runner', options.implementRunner);
  pushOpt(args, '--verify-runner', options.verifyRunner);
  pushOpt(args, '--model', options.model);
  pushOpt(args, '--max-concurrency', options.maxConcurrency);
  pushOpt(args, '--max-retries', options.maxRetries);
  pushOpt(args, '--verify-cmd', options.verifyCmd);
  pushOpt(args, '--dag-file', options.dagFile);
  pushOpt(args, '--plan-instructions', options.planInstructions);
  pushOpt(args, '--implement-instructions', options.implementInstructions);
  pushOpt(args, '--verify-instructions', options.verifyInstructions);
  args.push('--json');
  return withGlobalDb(options.dbPath, args);
}

export function buildApproveArgs(stepId: string, runId?: string, dbPath?: string): string[] {
  const args = ['approve', '--step', stepId];
  pushOpt(args, '--run', runId);
  args.push('--json');
  return withGlobalDb(dbPath, args);
}

export function buildFixArgs(
  stepId: string,
  reason: string,
  runId?: string,
  dbPath?: string,
): string[] {
  const args = ['fix', '--step', stepId, '--reason', reason];
  pushOpt(args, '--run-id', runId);
  args.push('--json');
  return withGlobalDb(dbPath, args);
}

export function buildRunStreamArgs(options: SynodRunOptions): string[] {
  const args = ['run'];
  pushOpt(args, '--run-id', options.runId);
  pushOpt(args, '--step', options.step);
  pushOpt(args, '--directive', options.directive);
  pushOpt(args, '--handoff-file', options.handoffFile);
  if (options.auto) {
    args.push('--auto');
  }
  args.push('--stream-json');
  return withGlobalDb(options.dbPath, args);
}

export interface SynodStreamCallbacks {
  onEvent: (streamId: string, event: EngineEvent) => void;
  onStreamEnd: (streamId: string, exitCode: number | null, error?: string) => void;
}

export interface SynodEngineManagerOptions {
  searchRoots?: string[];
  defaultDbPath?: string;
}

interface ActiveRunEntry {
  child: ChildProcess;
  cancelled: boolean;
}

/**
 * Manages invocations of the Rust `synod` CLI binary and tracks active
 * streaming `--stream-json` child processes for clean cancellation on shutdown.
 */
export class SynodEngineManager {
  private readonly searchRoots: string[];
  private readonly defaultDbPath?: string;
  private readonly activeRuns = new Map<string, ActiveRunEntry>();

  constructor(options: SynodEngineManagerOptions = {}) {
    this.searchRoots = options.searchRoots ?? [process.cwd()];
    this.defaultDbPath = options.defaultDbPath;
  }

  resolveBinary(): string {
    return resolveSynodBinary(this.searchRoots);
  }

  activeRunCount(): number {
    return this.activeRuns.size;
  }

  private execJson<T>(args: string[], cwd?: string): Promise<T> {
    const binary = this.resolveBinary();
    return new Promise((resolve, reject) => {
      execFile(
        binary,
        args,
        { cwd, maxBuffer: 20 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error) {
            const detail = stderr.trim() || stdout.trim() || error.message;
            reject(new Error(detail));
            return;
          }
          try {
            resolve(JSON.parse(stdout) as T);
          } catch (parseErr) {
            const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
            reject(new Error(`Invalid JSON output from synod CLI: ${msg}`));
          }
        },
      );
    });
  }

  listRuns(limit?: number): Promise<SynodRunSummary[]> {
    return this.execJson<SynodRunSummary[]>(buildRunsArgs(limit, this.defaultDbPath));
  }

  getStatus(runId?: string): Promise<SynodWorkflowRun> {
    return this.execJson<SynodWorkflowRun>(buildStatusArgs(runId, this.defaultDbPath));
  }

  initRun(options: SynodInitOptions): Promise<SynodWorkflowRun> {
    const merged: SynodInitOptions = {
      ...options,
      dbPath: options.dbPath ?? this.defaultDbPath,
    };
    return this.execJson<SynodWorkflowRun>(buildInitArgs(merged), options.repo);
  }

  approveStep(stepId: string, runId?: string): Promise<SynodWorkflowRun> {
    return this.execJson<SynodWorkflowRun>(
      buildApproveArgs(stepId, runId, this.defaultDbPath),
    );
  }

  fixStep(stepId: string, reason: string, runId?: string): Promise<SynodWorkflowRun> {
    return this.execJson<SynodWorkflowRun>(
      buildFixArgs(stepId, reason, runId, this.defaultDbPath),
    );
  }

  startRun(options: SynodRunOptions, callbacks: SynodStreamCallbacks): { streamId: string } {
    const streamId = randomUUID();
    const merged: SynodRunOptions = {
      ...options,
      dbPath: options.dbPath ?? this.defaultDbPath,
    };
    const binary = this.resolveBinary();
    const args = buildRunStreamArgs(merged);

    const child = spawn(binary, args, {
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    const entry: ActiveRunEntry = { child, cancelled: false };
    this.activeRuns.set(streamId, entry);

    let stderrBuf = '';
    let ended = false;

    const finalize = (exitCode: number | null, error?: string) => {
      if (ended) return;
      ended = true;
      this.activeRuns.delete(streamId);
      callbacks.onStreamEnd(streamId, exitCode, error);
    };

    const parser = createNdjsonLineParser<EngineEvent>({
      onEvent: (event) => {
        callbacks.onEvent(streamId, event);
      },
      onMalformedLine: (line, err) => {
        console.warn(`[synod:${streamId}] malformed NDJSON line (${err.message}): ${line}`);
      },
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      parser.push(chunk);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < 64 * 1024) {
        stderrBuf += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      finalize(null, err.message);
    });

    child.on('close', (code) => {
      parser.flush();
      if (entry.cancelled) {
        finalize(code, 'Cancelled by user');
      } else if (code !== 0) {
        const msg = stderrBuf.trim() || `synod exited with status ${code ?? 'null'}`;
        finalize(code, msg);
      } else {
        finalize(code);
      }
    });

    return { streamId };
  }

  private terminateEntry(entry: ActiveRunEntry): void {
    entry.cancelled = true;
    try {
      if (process.platform !== 'win32' && entry.child.pid) {
        process.kill(-entry.child.pid, 'SIGTERM');
        return;
      }
      entry.child.kill('SIGTERM');
    } catch {
      try {
        entry.child.kill('SIGTERM');
      } catch {
        // Child already exited
      }
    }
  }

  cancel(streamId: string): boolean {
    const entry = this.activeRuns.get(streamId);
    if (!entry || entry.cancelled) return false;
    this.terminateEntry(entry);
    return true;
  }

  cancelAll(): void {
    for (const [streamId, entry] of this.activeRuns.entries()) {
      this.activeRuns.delete(streamId);
      this.terminateEntry(entry);
    }
  }
}
