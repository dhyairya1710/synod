import path from 'node:path';
import { ensureShellOnPath, mergeEnv, runCommand, rustEnv } from './build-embedded.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const allowTempZig = process.argv.slice(2).includes('--use-temp-zig');

runCommand('npm', ['run', 'typecheck']);
runCommand('npm', ['run', 'lint']);
runCommand('npm', ['test']);
runCommand('npm', ['run', 'build:web']);
runCommand('npm', ['run', 'build:electron']);

let rustConfig;
try {
  rustConfig = rustEnv({ allowTempZig });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const { toolchain } = rustConfig;
const env = ensureShellOnPath(rustConfig.env);
const prefix = toolchain ? [toolchain] : [];
runCommand('cargo', [...prefix, 'test', '--locked', '--workspace', '--manifest-path', 'engine/Cargo.toml'], env);
runCommand(
  'cargo',
  [...prefix, 'clippy', '--locked', '--workspace', '--all-targets', '--manifest-path', 'engine/Cargo.toml', '--', '-D', 'warnings'],
  env,
);
runCommand(
  'cargo',
  [...prefix, 'test', '--locked', '--manifest-path', 'engine/Cargo.toml', '-p', 'synod-web', '-p', 'synod-cli', '--features', 'embed-ui'],
  mergeEnv(env, { SYNOD_WEB_DIST: path.join(repoRoot, 'dist') }),
);
