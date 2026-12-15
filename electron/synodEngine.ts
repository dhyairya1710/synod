import fs from 'fs';
import os from 'os';
import { StringDecoder } from 'node:string_decoder';
import path from 'path';
import { execFile, spawn, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import type {
  EngineEvent,
  SynodInitOptions,
  SynodRunOptions,
  SynodRunSummary,
  SynodWorkflowRun,
} from '@synod/shared/types/workflow';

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
  const decoder = new StringDecoder('utf8');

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
      buffer += typeof chunk === 'string' ? decoder.end() + chunk : decoder.write(chunk);
      buffer = buffer.replace(/\r\n/g, '\n');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
      }
    },
    flush() {
      const remaining = buffer + decoder.end();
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
  resourcesPath?: string,
): string {
  const override = env.SYNOD_BIN?.trim();
  if (override) {
    return override.includes('/') || (platform === 'win32' && override.includes('\\'))
      ? path.resolve(override) : override;
  }

  const exeName = platform === 'win32' ? 'synod.exe' : 'synod';
  if (resourcesPath) {
    for (const folder of ['bin', '']) {
      const bundled = path.resolve(resourcesPath, folder, exeName);
      if (existsSync(bundled)) return bundled;
    }
  }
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

// Desktop sessions can omit user install directories from PATH. Preserve the
// session's display, credentials, and search order when supplementing it.
export function engineEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (process.platform === 'win32') return env;
  const home = env.HOME || os.homedir();
  const paths = new Set((env.PATH ?? '/usr/bin:/bin').split(path.delimiter).filter(Boolean));
  for (const dir of [env.NVM_BIN, path.join(home, '.local/bin'), path.join(home, '.cargo/bin'), '/usr/local/bin']) {
    if (dir && path.isAbsolute(dir)) paths.add(dir);
  }
  return { ...env, PATH: Array.from(paths).join(path.delimiter) };
}

function withGlobalDb(dbPath: string | undefined, args: string[]): string[] {
  return dbPath ? ['--db', dbPath, ...args] : args;
}

function pushOpt(args: string[], flag: string, value: string | number | undefined): void {
  if (value !== undefined && value !== '') {
    if (String(value).startsWith('-')) args.push(`${flag}=${value}`);
    else args.push(flag, String(value));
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

export function buildInitArgs(options: SynodInitOptions & { dbPath?: string }): string[] {
  const args = ['init'];
  pushOpt(args,'--goal',options.goal);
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
  const args = ['approve'];
  pushOpt(args,'--step',stepId);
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
  const args = ['fix'];
  pushOpt(args,'--step',stepId);
  pushOpt(args,'--reason',reason);
  pushOpt(args, '--run-id', runId);
  args.push('--json');
  return withGlobalDb(dbPath, args);
}

export function buildRunStreamArgs(options: SynodRunOptions & { dbPath?: string }): string[] {
  const args = ['run'];
  pushOpt(args, '--run-id', options.runId);
  pushOpt(args, '--step', options.step);
  pushOpt(args, '--directive', options.directive);
  pushOpt(args, '--handoff-file', options.handoffFile);
  if (options.auto === true) {
    args.push('--auto');
  }
  if (typeof options.maxTurns === 'number' && options.maxTurns > 0) {
    args.push('--max-turns', String(options.maxTurns));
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
  resourcesPath?: string;
  defaultDbPath?: string;
}

interface ActiveRunEntry {
  child: ChildProcess;
  cancelled: boolean;
  closed: Promise<void>;
  killTimer?: NodeJS.Timeout;
}

/**
 * Manages invocations of the Rust `synod` CLI binary and tracks active
 * streaming `--stream-json` child processes for clean cancellation on shutdown.
 */
export class SynodEngineManager {
  private readonly resourcesPath?: string;
  private readonly searchRoots: string[];
  private readonly defaultDbPath?: string;
  private readonly activeRuns = new Map<string, ActiveRunEntry>();

  constructor(options: SynodEngineManagerOptions = {}) {
    this.resourcesPath = options.resourcesPath;
    this.searchRoots = options.searchRoots ?? [process.cwd()];
    this.defaultDbPath = options.defaultDbPath;
  }

  resolveBinary(): string {
    return resolveSynodBinary(this.searchRoots, process.env, undefined, process.platform, this.resourcesPath);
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
        { cwd, env: engineEnvironment(), maxBuffer: 20 * 1024 * 1024 },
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
    const merged = {
      ...options,
      dbPath: this.defaultDbPath,
    };
    return this.execJson<SynodWorkflowRun>(buildInitArgs(merged));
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

  steerStep(stepId:string, directive:string, runId?:string): Promise<SynodWorkflowRun> {
    const args = ['steer','--json'];
    pushOpt(args,'--step',stepId);
    pushOpt(args,'--directive',directive);
    pushOpt(args,'--run-id',runId);
    return this.execJson(withGlobalDb(this.defaultDbPath,args));
  }

  startRun(options: SynodRunOptions, callbacks: SynodStreamCallbacks): { streamId: string } {
    const streamId = randomUUID();
    const merged = {
      ...options,
      dbPath: this.defaultDbPath,
    };
    const binary = this.resolveBinary();
    const args = buildRunStreamArgs(merged);

    const child = spawn(binary, args, {
      env: engineEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    const entry: ActiveRunEntry = {
      child,
      cancelled: false,
      closed: new Promise<void>(resolve => child.once('close', () => resolve())),
    };
    this.activeRuns.set(streamId, entry);

    let stderrBuf = '';
    let ended = false;

    const finalize = (exitCode: number | null, error?: string) => {
      if (ended) return;
      ended = true;
      if (entry.killTimer) {
        clearTimeout(entry.killTimer);
        entry.killTimer = undefined;
      }
      this.activeRuns.delete(streamId);
      callbacks.onStreamEnd(streamId, exitCode, error);
    };

    const parser = createNdjsonLineParser<EngineEvent>({
      onEvent: (event) => {
        callbacks.onEvent(streamId, event);
      },
      onMalformedLine: () => {
        console.warn(`[synod:${streamId}] malformed NDJSON line`);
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

    // 'error' can precede 'close', including when delivery of a signal fails.
    let processError: string | undefined;
    child.on('error', err => { processError = err.message; });

    child.on('close', (code) => {
      parser.flush();
      if (entry.cancelled) {
        finalize(code, 'Cancelled by user');
      } else if (processError) {
        finalize(code, processError);
      } else if (code !== 0) {
        const msg = stderrBuf.trim() || `synod exited with status ${code ?? 'null'}`;
        finalize(code, msg);
      } else {
        finalize(code);
      }
    });

    return { streamId };
  }

  private signalEntry(entry: ActiveRunEntry, signal: NodeJS.Signals): void {
    try {
      if (process.platform !== 'win32' && entry.child.pid) {
        process.kill(-entry.child.pid, signal);
        return;
      }
      entry.child.kill(signal);
    } catch {
      try {
        entry.child.kill(signal);
      } catch {
        // Child already exited
      }
    }
  }

  private terminateEntry(entry: ActiveRunEntry): void {
    entry.cancelled = true;
    this.signalEntry(entry, 'SIGTERM');
    // A group member can retain stdout after the leader exits. The close
    // event (which clears this timer) waits for those pipes to close too.
    entry.killTimer = setTimeout(() => this.signalEntry(entry, 'SIGKILL'), 2000);
  }

  cancel(streamId: string): boolean {
    const entry = this.activeRuns.get(streamId);
    if (!entry || entry.cancelled) return false;
    this.terminateEntry(entry);
    return true;
  }

  async cancelAll(): Promise<void> {
    const entries = [...this.activeRuns.values()];
    for (const entry of entries) {
      if (!entry.cancelled) this.terminateEntry(entry);
    }
    await Promise.all(entries.map(entry => entry.closed));
  }
}
