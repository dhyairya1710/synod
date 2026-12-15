import path from 'node:path';
import { runCommand, rustEnv } from './build-embedded.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');

runCommand('npm', ['run', 'typecheck']);
runCommand('npm', ['run', 'lint']);
runCommand('npm', ['test']);
runCommand('npm', ['run', 'build:web']);
runCommand('npm', ['run', 'build:electron']);

const { toolchain, env } = rustEnv();
const prefix = toolchain ? [toolchain] : [];
runCommand('cargo', [...prefix, 'test', '--workspace', '--manifest-path', 'engine/Cargo.toml'], env);
runCommand(
  'cargo',
  [...prefix, 'clippy', '--workspace', '--all-targets', '--manifest-path', 'engine/Cargo.toml', '--', '-D', 'warnings'],
  env,
);
runCommand(
  'cargo',
  [...prefix, 'test', '--manifest-path', 'engine/Cargo.toml', '-p', 'synod-web', '--features', 'embed-ui'],
  { ...env, SYNOD_WEB_DIST: path.join(repoRoot, 'dist') },
);
