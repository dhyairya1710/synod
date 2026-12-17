import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { packInstaller } from '../../scripts/pack-installer.mjs';
import { checkFiles, checkWindowsX64, packLauncher } from '../../scripts/pack-launcher.mjs';

const require = createRequire(import.meta.url);
const { buildLaunchArgs, resolveBinaryPath, runCli } = require('../../packages/cli/bin/synod.cjs');
const launcher = require('../../packages/cli/package.json');
const root = require('../../package.json');

describe('Windows x64 npm launcher', () => {
  it('keeps npm distribution separate from the private workspace', () => {
    expect(root.private).toBe(true);
    expect(launcher).toMatchObject({
      name: '@dhyairya1710/synod',
      version: root.version,
      os: ['win32'],
      cpu: ['x64'],
      bin: { synod: 'bin/synod.cjs' },
    });
    expect(launcher.files).toContain('vendor/win32-x64/synod.exe');
    expect(launcher.scripts).toBeUndefined();
    expect(readFileSync(require.resolve('../../packages/cli/bin/synod.cjs'), 'utf8'))
      .toMatch(/^#!\/usr\/bin\/env node\r?\n/);
  });

  it('opens ui only for an empty command line', () => {
    expect(buildLaunchArgs()).toEqual(['ui']);
    expect(buildLaunchArgs(['--help'])).toEqual(['--help']);
    expect(buildLaunchArgs(['ui', '--no-open'])).toEqual(['ui', '--no-open']);
  });

  it('preserves cwd, argument boundaries, shared console shutdown and exit status', () => {
    const packageRoot = mkdtempSync(path.join(os.tmpdir(), 'synod launcher '));
    try {
      const binary = resolveBinaryPath(packageRoot);
      expect(binary).toBe(path.join(packageRoot, 'vendor', 'win32-x64', 'synod.exe'));
      mkdirSync(path.dirname(binary), { recursive: true });
      writeFileSync(binary, '');
      const cwd = path.join(packageRoot, 'other work');
      const args = ['ui', '--workspace', 'C:\\Projects\\A & B (test)'];
      const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
      const spawn = vi.fn(() => child);
      const exit = vi.fn();
      const prior = process.listeners('SIGINT');
      runCli(args, { platform: 'win32', arch: 'x64', cwd, packageRoot, spawn, exit });
      const handler = process.listeners('SIGINT').find((fn) => !prior.includes(fn));
      try {
        expect(spawn).toHaveBeenCalledWith(binary, args, expect.objectContaining({
          cwd, stdio: 'inherit', shell: false, windowsHide: false,
        }));
        handler();
        expect(child.kill).not.toHaveBeenCalled();
        expect(exit).not.toHaveBeenCalled();
      } finally {
        child.emit('exit', 17, null);
      }
      expect(exit).toHaveBeenCalledWith(17);
      expect(process.listeners('SIGINT')).toEqual(prior);
    } finally {
      rmSync(packageRoot, { recursive: true, force: true });
    }
  });

  it.each([['linux', 'x64'], ['win32', 'arm64']])('explains unsupported %s-%s', (platform, arch) => {
    const fail = vi.fn();
    const exit = vi.fn();
    expect(runCli([], { platform, arch, fail, exit })).toBeNull();
    expect(fail).toHaveBeenCalledWith(expect.stringContaining('Windows with x64 Node.js'));
    expect(exit).toHaveBeenCalledWith(1);
  });
});

describe('npm package integrity', () => {
  it('requires the expected ZIP checksum before extracting any files', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'synod checks '));
    try {
      const filename = `synod-v${root.version}-windows-x64.zip`;
      writeFileSync(path.join(dir, 'SHA256SUMS.txt'), `${'0'.repeat(64)} *${filename}\n`);
      writeFileSync(path.join(dir, filename), 'corrupt');
      expect(() => packLauncher(dir)).toThrow('Checksum mismatch');
      expect(() => packInstaller(dir, 'unused')).toThrow('Checksum mismatch');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects extra files, duplicates and incorrect platform binaries', () => {
    checkFiles(['b', 'a'], ['a', 'b']);
    expect(() => checkFiles(['a', 'a'], ['a', 'b'])).toThrow('Unexpected');
    expect(() => checkFiles(['a', '../b'], ['a'])).toThrow('Unexpected');
    expect(() => checkWindowsX64(Buffer.alloc(0))).toThrow('Windows x64');
    const pe = Buffer.alloc(128);
    pe.write('MZ');
    pe.writeUInt32LE(64, 0x3c);
    pe.write('PE', 64);
    pe.writeUInt16LE(0xaa64, 68);
    expect(() => checkWindowsX64(pe)).toThrow('Windows x64');
    pe.writeUInt16LE(0x8664, 68);
    checkWindowsX64(pe);
  });
});
