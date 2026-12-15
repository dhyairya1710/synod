import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { promisify } from 'node:util';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { agents, type AgentId } from '@synod/shared/utils/agents';

const run = promisify(execFile);
const home = homedir();
const windows = process.platform === 'win32';
const programs = path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData/Local'), 'Programs');
const installed = process.env.ProgramFiles || 'C:/Program Files';
const candidates: Record<AgentId, string[]> = {
  codex: [
    ...[
      ...(process.env.PATH || '').split(path.delimiter),
      path.join(home, '.local/bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ]
      .filter((p) => path.isAbsolute(p) && path.resolve(p) !== process.cwd())
      .map((p) => path.join(p, windows ? 'codex.exe' : 'codex')),
    '/Applications/Codex.app/Contents/Resources/codex',
  ],
  antigravity: [
    path.join(programs, 'antigravity/Antigravity.exe'),
    path.join(installed, 'Antigravity/Antigravity.exe'),
    '/Applications/Antigravity.app/Contents/MacOS/Antigravity',
  ],
  cursor: [
    path.join(programs, 'cursor/Cursor.exe'),
    path.join(installed, 'Cursor/Cursor.exe'),
    '/Applications/Cursor.app/Contents/MacOS/Cursor',
  ],
  chatgpt: [path.join(programs, 'ChatGPT/ChatGPT.exe'), '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT'],
  claude: [
    path.join(programs, 'Claude/Claude.exe'),
    path.join(home, 'AppData/Local/AnthropicClaude/Claude.exe'),
    '/Applications/Claude.app/Contents/MacOS/Claude',
  ],
};

// Desktop shortcuts do not always inherit the CLI's PATH. Query only known package names.
async function storePackages() {
  const result = new Map<string, string>();
  if (!windows) return result;
  const exe = path.join(
    process.env.SystemRoot || 'C:/Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  );
  try {
    const { stdout } = await run(
      exe,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Get-AppxPackage | Where-Object { $_.Name -in 'OpenAI.Codex','OpenAI.ChatGPT-Desktop','Claude','Anthropic.Claude' } | ForEach-Object { $_.Name + '|' + $_.InstallLocation }",
      ],
      { windowsHide: true, timeout: 4800, maxBuffer: 16384 },
    );
    for (const row of stdout.split(/\r?\n/)) {
      const [name, dir] = row.split('|');
      if (dir && path.isAbsolute(dir)) result.set(name.toLowerCase(), dir);
    }
  } catch {
    /* PATH and standalone installations still work. */
  }
  return result;
}
export async function executable(paths: string[]) {
  for (const file of paths) {
    if (
      !path.isAbsolute(file) ||
      (windows && (!/^[a-z]:[\\/]/i.test(file) || !file.toLowerCase().endsWith('.exe')))
    )
      continue;
    try {
      if (!(await stat(file)).isFile()) continue;
      await access(file, constants.X_OK);
      return file;
    } catch {
      /* Missing, locked or not executable. */
    }
  }
}
function codexPaths(packages: Map<string, string>) {
  if (process.env.SYNOD_CODEX_BIN) return [process.env.SYNOD_CODEX_BIN];
  const dir = packages.get('openai.codex');
  return dir
    ? [path.join(dir, 'app/resources/codex.exe'), ...candidates.codex]
    : candidates.codex;
}
let detectedCodex: string | undefined;
let pending: Promise<AgentId[]> | undefined;
export function installedAgents(): Promise<AgentId[]> {
  pending ??= storePackages()
    .then(async (packages) => {
      const ids = Object.keys(agents) as AgentId[];
      const available = await Promise.all(
        ids.map(async (id) => {
          if (id === 'chatgpt' && packages.has('openai.chatgpt-desktop')) return true;
          if (id === 'claude' && (packages.has('claude') || packages.has('anthropic.claude'))) return true;
          if (id === 'codex') {
            detectedCodex = await executable(codexPaths(packages));
            return !!detectedCodex;
          }
          return !!(await executable(candidates[id]));
        }),
      );
      return ids.filter((_, i) => available[i]);
    })
    .finally(() => {
      pending = undefined;
    });
  return pending;
}

export async function codexReply(system: string, input: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!detectedCodex || !(await executable([detectedCodex]))) await installedAgents();
  const bin = detectedCodex;
  if (!bin) throw Error('Codex CLI is unavailable. Rescan apps or choose another Boss AI.');
  signal.throwIfAborted();
  const dir = await mkdtemp(path.join(tmpdir(), 'synod-boss-'));
  try {
    const output = path.join(dir, 'answer.txt');
    const args = [
      'exec',
      '--ephemeral',
      '--ignore-user-config',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      ...['shell_tool', 'unified_exec', 'apps', 'hooks', 'plugins', 'multi_agent'].flatMap((f) => [
        '--disable',
        f,
      ]),
      '-c',
      'web_search="disabled"',
      '--output-last-message',
      output,
      '-',
    ];
    const response = run(bin, args, {
      cwd: dir,
      windowsHide: true,
      signal,
      timeout: 120000,
      maxBuffer: 2_000_000,
    });
    response.child.stdin
      ?.on('error', () => {})
      .end(
        'Respond with text only. Do not use tools, read files, or perform actions.\n' + system + '\n' + input,
      );
    await response;
    if ((await stat(output)).size > 2_000_000) throw Error();
    const answer = (await readFile(output, 'utf8')).trim();
    if (!answer || answer.length > 500000) throw Error();
    return answer;
  } catch {
    throw Error(
      signal.aborted
        ? 'Stopped.'
        : 'Codex did not return a usable reply. Check CLI sign-in and version, or switch Boss AI.',
    );
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
