#!/usr/bin/env node
'use strict';

const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

const SUPPORTED_PLATFORM = 'win32';
const SUPPORTED_ARCH = 'x64';
const BUILD_FROM_SOURCE_URL = 'https://github.com/dhyairya1710/synod#build-from-source';

function formatUnsupportedError(platform = process.platform, arch = process.arch) {
  return (
    `Synod v0.1.0 Developer Preview currently bundles a prebuilt executable only for Windows x64 (${SUPPORTED_PLATFORM}-${SUPPORTED_ARCH}). ` +
    `Detected platform: ${platform}-${arch}.\n` +
    `To build and run from source on this platform, see: ${BUILD_FROM_SOURCE_URL}`
  );
}

function resolveBinaryPath(packageRoot = path.resolve(__dirname, '..')) {
  return path.join(packageRoot, 'vendor', 'win32-x64', 'synod.exe');
}

function buildLaunchArgs(rawArgs = []) {
  return rawArgs.length === 0 ? ['ui'] : rawArgs;
}

function runCli(rawArgs = process.argv.slice(2), options = {}) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const packageRoot = options.packageRoot ?? path.resolve(__dirname, '..');
  const exit = options.exit ?? ((code) => process.exit(code));
  const fail = options.fail ?? ((msg) => console.error(msg));

  if (platform !== SUPPORTED_PLATFORM || arch !== SUPPORTED_ARCH) {
    fail(formatUnsupportedError(platform, arch));
    exit(1);
    return null;
  }

  const binaryPath = resolveBinaryPath(packageRoot);
  if (!existsSync(binaryPath)) {
    fail(
      `Bundled synod.exe binary was not found at ${binaryPath}.\n` +
        'Reinstall @dhyairya1710/synod or download the Windows x64 ZIP from https://github.com/dhyairya1710/synod/releases.',
    );
    exit(1);
    return null;
  }

  const launchArgs = buildLaunchArgs(rawArgs);
  const child = spawn(binaryPath, launchArgs, {
    cwd,
    env,
    stdio: 'inherit',
    shell: false,
    windowsHide: false,
  });

  // Let synod.exe handle console Ctrl+C shutdown cleanly before Node exits.
  const onSigint = () => {};
  const onSigterm = () => {
    if (!child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore shutdown races if child has already exited.
      }
    }
  };

  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);

  const cleanupSignals = () => {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
  };

  child.on('error', (error) => {
    cleanupSignals();
    fail(`Failed to launch ${binaryPath}: ${error.message}`);
    exit(1);
  });

  child.on('exit', (code, signal) => {
    cleanupSignals();
    if (typeof code === 'number') {
      exit(code);
      return;
    }
    if (signal === 'SIGINT') {
      exit(130);
      return;
    }
    exit(signal ? 1 : 0);
  });

  return child;
}

if (require.main === module) {
  runCli();
}

module.exports = {
  BUILD_FROM_SOURCE_URL,
  SUPPORTED_ARCH,
  SUPPORTED_PLATFORM,
  buildLaunchArgs,
  formatUnsupportedError,
  resolveBinaryPath,
  runCli,
};
