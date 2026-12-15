import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const release = args.includes('--release');

export function runCommand(command, commandArgs, extraEnv = {}) {
  const isWinNpm = process.platform === 'win32' && command === 'npm';
  const executable =
    isWinNpm && process.env.npm_execpath
      ? process.execPath
      : isWinNpm
        ? process.env.ComSpec || 'cmd.exe'
        : command;
  const finalArgs =
    isWinNpm && process.env.npm_execpath
      ? [process.env.npm_execpath, ...commandArgs]
      : isWinNpm
        ? ['/d', '/s', '/c', 'npm.cmd', ...commandArgs]
        : commandArgs;
  const result = spawnSync(executable, finalArgs, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: false,
    env: { ...process.env, ...extraEnv },
  });
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

export function rustEnv() {
  const env = { ...process.env };
  if (process.platform === 'win32') {
    const toolsDir = path.join(os.tmpdir(), 'synod-tools');
    const zigCc = path.join(toolsDir, 'bin', 'zigcc.cmd');
    const zigAr = path.join(toolsDir, 'bin', 'zigar.cmd');
    const zigDir = path.join(toolsDir, 'zig', 'ziglang');
    const gitBin = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Git', 'bin');
    if (existsSync(zigCc) && existsSync(zigAr) && !env.CC) {
      env.CC = zigCc;
      env.AR = zigAr;
      env.RUSTFLAGS = env.RUSTFLAGS || '-C linker=rust-lld -C linker-flavor=ld.lld -C link-self-contained=yes';
      env.PATH = [path.join(toolsDir, 'bin'), zigDir, gitBin, env.PATH].filter(Boolean).join(path.delimiter);
      return { toolchain: '+stable-gnu', env };
    }
  }
  return { toolchain: null, env };
}

if (process.argv[1] === import.meta.filename) {
  console.log('1/2 Building pure browser frontend (dist/)...');
  runCommand('npm', ['run', 'build:web']);

  console.log(`2/2 Building synod-cli with embedded web UI (${release ? 'release' : 'debug'})...`);
  const { toolchain, env } = rustEnv();
  const cargoArgs = [
    ...(toolchain ? [toolchain] : []),
    'build',
    '--manifest-path',
    'engine/Cargo.toml',
    '-p',
    'synod-cli',
    '--features',
    'embed-ui',
    ...(release ? ['--release'] : []),
  ];
  runCommand('cargo', cargoArgs, { ...env, SYNOD_WEB_DIST: path.join(repoRoot, 'dist') });
}
