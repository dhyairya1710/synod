import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ensureShellOnPath,
  getEnvValue,
  mergeEnv,
  prependPath,
  resolveCargo,
  rustEnv,
  setEnvValue,
} from '../../scripts/build-embedded.mjs';
import {
  assertSafeArchiveEntries,
  generateReadmeTxt,
  generateThirdPartyNotices,
  listTarEntries,
  listZipEntries,
  packageWindowsRelease,
  sha256File,
  verifySha256Sums,
} from '../../scripts/package-release.mjs';

const require = createRequire(import.meta.url);
const launcher = require('../../packages/cli/bin/synod.cjs');
const repoRoot = path.resolve(import.meta.dirname, '../..');

function makeExists(paths) {
  const normalized = new Set(paths.map((p) => p.toLowerCase()));
  return (candidate) => normalized.has(String(candidate).toLowerCase());
}

describe('build-embedded Windows env & toolchain resolution', () => {
  it('merges Windows env keys case-insensitively without duplicates', () => {
    const merged = mergeEnv(
      { Path: 'C:\\Windows\\System32;C:\\Users\\dev\\.cargo\\bin', ComSpec: 'cmd.exe' },
      { PATH: 'C:\\Tools;C:\\Windows\\System32;C:\\Users\\dev\\.cargo\\bin', COMSPEC: 'pwsh.exe' },
      'win32',
    );

    const pathKeys = Object.keys(merged).filter((k) => k.toLowerCase() === 'path');
    const comspecKeys = Object.keys(merged).filter((k) => k.toLowerCase() === 'comspec');
    expect(pathKeys).toEqual(['PATH']);
    expect(comspecKeys).toEqual(['COMSPEC']);
    expect(merged.PATH).toContain('C:\\Users\\dev\\.cargo\\bin');
  });

  it('preserves mixed-case Path when prepending directories and avoids trailing-slash duplicates', () => {
    const env = { Path: 'C:\\Windows\\System32\\;C:\\Users\\dev\\.cargo\\bin' };
    prependPath(env, ['C:\\Custom\\bin', 'C:\\Windows\\System32'], 'win32');

    const pathKeys = Object.keys(env).filter((k) => k.toLowerCase() === 'path');
    expect(pathKeys).toHaveLength(1);
    expect(getEnvValue(env, 'PATH', 'win32')).toBe(
      'C:\\Custom\\bin;C:\\Windows\\System32\\;C:\\Users\\dev\\.cargo\\bin',
    );
  });

  it('resolves cargo.exe from mixed-case Path on Windows', () => {
    const cargoExe = 'C:\\Users\\dev\\.cargo\\bin\\cargo.exe';
    const result = resolveCargo(
      { Path: 'C:\\Windows\\System32;C:\\Users\\dev\\.cargo\\bin' },
      { platform: 'win32', pathExists: makeExists([cargoExe]), homeDir: 'C:\\Users\\dev' },
    );
    expect(result).toEqual({
      executable: cargoExe,
      binDir: 'C:\\Users\\dev\\.cargo\\bin',
      fromPath: true,
    });
  });

  it('resolves cargo.exe from CARGO_HOME when missing from Path', () => {
    const cargoExe = 'D:\\Rust\\CargoHome\\bin\\cargo.exe';
    const config = rustEnv({
      platform: 'win32',
      baseEnv: {
        Path: 'C:\\Windows\\System32',
        CARGO_HOME: 'D:\\Rust\\CargoHome',
        VCINSTALLDIR: 'C:\\VS\\VC\\',
      },
      pathExists: makeExists([cargoExe]),
      homeDir: 'C:\\Users\\dev',
      tempDir: 'C:\\Temp',
    });

    expect(config.cargo).toBe(cargoExe);
    expect(config.toolchain).toBeNull();
    expect(getEnvValue(config.env, 'PATH', 'win32')).toBe('D:\\Rust\\CargoHome\\bin;C:\\Windows\\System32');
    expect(Object.keys(config.env).filter((k) => k.toLowerCase() === 'path')).toHaveLength(1);
  });

  it('prefers MSVC over temp zig tools when VS Build Tools exist', () => {
    const cargoExe = 'C:\\Users\\dev\\.cargo\\bin\\cargo.exe';
    const vswhere = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer\\vswhere.exe';
    const tempZigCc = 'C:\\Temp\\synod-tools\\bin\\zigcc.cmd';
    const tempZigAr = 'C:\\Temp\\synod-tools\\bin\\zigar.cmd';

    const config = rustEnv({
      platform: 'win32',
      baseEnv: { Path: 'C:\\Users\\dev\\.cargo\\bin;C:\\Windows\\System32', SYNOD_USE_TEMP_ZIG: '1' },
      pathExists: makeExists([cargoExe, vswhere, tempZigCc, tempZigAr]),
      homeDir: 'C:\\Users\\dev',
      tempDir: 'C:\\Temp',
    });

    expect(config.toolchain).toBeNull();
    expect(getEnvValue(config.env, 'CC', 'win32')).toBeUndefined();
    expect(getEnvValue(config.env, 'PATH', 'win32')).toBe(
      'C:\\Users\\dev\\.cargo\\bin;C:\\Windows\\System32',
    );
  });

  it('uses standard MinGW GNU toolchain on PATH without temp tools', () => {
    const cargoExe = 'C:\\Users\\dev\\.cargo\\bin\\cargo.exe';
    const gccExe = 'C:\\msys64\\mingw64\\bin\\gcc.exe';
    const arExe = 'C:\\msys64\\mingw64\\bin\\ar.exe';

    const config = rustEnv({
      platform: 'win32',
      baseEnv: { Path: 'C:\\Users\\dev\\.cargo\\bin;C:\\msys64\\mingw64\\bin' },
      pathExists: makeExists([cargoExe, gccExe, arExe]),
      homeDir: 'C:\\Users\\dev',
      tempDir: 'C:\\Temp',
    });

    expect(config.toolchain).toBe('+stable-gnu');
    expect(getEnvValue(config.env, 'CC', 'win32')).toBeUndefined();
  });

  it('does NOT silently depend on temp zig tools without explicit opt-in', () => {
    const cargoExe = 'C:\\Users\\dev\\.cargo\\bin\\cargo.exe';
    const zigCc = 'C:\\Temp\\synod-tools\\bin\\zigcc.cmd';
    const zigAr = 'C:\\Temp\\synod-tools\\bin\\zigar.cmd';

    expect(() =>
      rustEnv({
        platform: 'win32',
        baseEnv: { Path: 'C:\\Windows\\System32;C:\\Users\\dev\\.cargo\\bin' },
        pathExists: makeExists([cargoExe, zigCc, zigAr]),
        homeDir: 'C:\\Users\\dev',
        tempDir: 'C:\\Temp',
      }),
    ).toThrow(/disabled by default.*SYNOD_USE_TEMP_ZIG=1/i);
  });

  it('activates temp zig tooling when explicitly opted in and preserves original Path', () => {
    const cargoExe = 'C:\\Users\\dev\\.cargo\\bin\\cargo.exe';
    const zigCc = 'C:\\Temp\\synod-tools\\bin\\zigcc.cmd';
    const zigAr = 'C:\\Temp\\synod-tools\\bin\\zigar.cmd';

    const config = rustEnv({
      platform: 'win32',
      baseEnv: {
        Path: 'C:\\Windows\\System32;C:\\Users\\dev\\.cargo\\bin',
        SYNOD_USE_TEMP_ZIG: '1',
      },
      pathExists: makeExists([cargoExe, zigCc, zigAr]),
      homeDir: 'C:\\Users\\dev',
      tempDir: 'C:\\Temp',
    });

    expect(config.toolchain).toBe('+stable-gnu');
    expect(getEnvValue(config.env, 'CC', 'win32')).toBe(zigCc);
    expect(getEnvValue(config.env, 'AR', 'win32')).toBe(zigAr);
    const pathVal = getEnvValue(config.env, 'PATH', 'win32');
    expect(pathVal).toContain('C:\\Temp\\synod-tools\\bin');
    expect(pathVal).toContain('C:\\Users\\dev\\.cargo\\bin');
    expect(pathVal).toContain('C:\\Windows\\System32');
    expect(Object.keys(config.env).filter((k) => k.toLowerCase() === 'path')).toHaveLength(1);
  });

  it('errors clearly when SYNOD_ZIG_TOOLS_DIR points to a missing wrapper', () => {
    const cargoExe = 'C:\\Users\\dev\\.cargo\\bin\\cargo.exe';
    expect(() =>
      rustEnv({
        platform: 'win32',
        baseEnv: {
          Path: 'C:\\Users\\dev\\.cargo\\bin',
          SYNOD_ZIG_TOOLS_DIR: 'D:\\missing-zig',
        },
        pathExists: makeExists([cargoExe]),
        homeDir: 'C:\\Users\\dev',
        tempDir: 'C:\\Temp',
      }),
    ).toThrow(/D:\\missing-zig.*zigcc\.cmd/i);
  });

  it('throws actionable errors when cargo or Windows C toolchain is missing', () => {
    expect(() =>
      resolveCargo({ Path: 'C:\\Windows\\System32' }, { platform: 'win32', pathExists: makeExists([]), homeDir: 'C:\\Users\\dev' }),
    ).toThrow(/Could not locate 'cargo' executable/);

    expect(() =>
      rustEnv({
        platform: 'win32',
        baseEnv: { Path: 'C:\\Users\\dev\\.cargo\\bin' },
        pathExists: makeExists(['C:\\Users\\dev\\.cargo\\bin\\cargo.exe']),
        homeDir: 'C:\\Users\\dev',
        tempDir: 'C:\\Temp',
      }),
    ).toThrow(/Visual Studio Build Tools|MinGW-w64/);
  });

  it('setEnvValue updates existing case-variant key cleanly', () => {
    const env = { Path: 'a', PATH: 'b' };
    setEnvValue(env, 'PATH', 'c', 'win32');
    expect(env).toEqual({ Path: 'c' });
  });

  it('appends Git bin to mixed-case Path when sh.exe is missing on Windows', () => {
    const shExe = 'C:\\Users\\dev\\AppData\\Local\\Programs\\Git\\bin\\sh.exe';
    const env = {
      Path: 'C:\\Windows\\System32;C:\\Users\\dev\\.cargo\\bin',
      LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
    };
    ensureShellOnPath(env, { platform: 'win32', pathExists: makeExists([shExe]) });
    expect(getEnvValue(env, 'PATH', 'win32')).toBe(
      'C:\\Windows\\System32;C:\\Users\\dev\\.cargo\\bin;C:\\Users\\dev\\AppData\\Local\\Programs\\Git\\bin',
    );
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'path')).toHaveLength(1);
  });
});

describe('@dhyairya1710/synod npm launcher package', () => {
  it('retains private root workspace and configures separate publishable CLI manifest', () => {
    const rootPkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const cliPkg = JSON.parse(readFileSync(path.join(repoRoot, 'packages', 'cli', 'package.json'), 'utf8'));
    expect(rootPkg.private).toBe(true);
    expect(cliPkg.private).toBeUndefined();
    expect(cliPkg.name).toBe('@dhyairya1710/synod');
    expect(cliPkg.bin).toEqual({ synod: './bin/synod.cjs' });
    expect(cliPkg.os).toEqual(['win32']);
    expect(cliPkg.cpu).toEqual(['x64']);
    expect(cliPkg.files).toEqual([
      'bin/',
      'vendor/',
      'README.md',
      'LICENSE-MIT',
      'LICENSE-APACHE',
      'THIRD_PARTY_NOTICES.txt',
    ]);
  });

  it('defaults zero args to ui and passes spaces & explicit CLI args verbatim', () => {
    expect(launcher.buildLaunchArgs([])).toEqual(['ui']);
    expect(launcher.buildLaunchArgs(['--help'])).toEqual(['--help']);
    expect(launcher.buildLaunchArgs(['ui', '--workspace', 'C:\\My Projects\\app'])).toEqual([
      'ui',
      '--workspace',
      'C:\\My Projects\\app',
    ]);
  });

  it('reports actionable errors on unsupported OS/arch or missing binary', () => {
    const errors = [];
    const exitCodes = [];
    launcher.runCli([], {
      platform: 'linux',
      arch: 'x64',
      fail: (msg) => errors.push(msg),
      exit: (code) => exitCodes.push(code),
    });
    expect(exitCodes).toEqual([1]);
    expect(errors[0]).toMatch(/Windows x64 \(win32-x64\)/);
    expect(errors[0]).toMatch(/build-from-source/);

    const missingErrors = [];
    const missingCodes = [];
    const emptyPkg = mkdtempSync(path.join(os.tmpdir(), 'synod-cli-empty-'));
    try {
      launcher.runCli([], {
        platform: 'win32',
        arch: 'x64',
        packageRoot: emptyPkg,
        fail: (msg) => missingErrors.push(msg),
        exit: (code) => missingCodes.push(code),
      });
      expect(missingCodes).toEqual([1]);
      expect(missingErrors[0]).toMatch(/Bundled synod\.exe binary was not found/);
    } finally {
      rmSync(emptyPkg, { recursive: true, force: true });
    }
  });
});

describe('package-release Windows ZIP & npm tarball packaging', () => {
  it('generates README.txt and THIRD_PARTY_NOTICES.txt with key user & license details', () => {
    const readme = generateReadmeTxt('0.1.0');
    expect(readme).toContain('Synod v0.1.0 Developer Preview');
    expect(readme).toContain('SYNOD_CHAT_URL');
    expect(readme).toContain('11434');
    expect(readme).toContain('%LOCALAPPDATA%\\synod\\chat-v1\\');

    const notices = generateThirdPartyNotices(repoRoot);
    expect(notices).toContain('MIT OR Apache-2.0');
    expect(notices).toContain('react 19.2.7');
    expect(notices).toContain('libsqlite3-sys');
    expect(notices).toContain('Public Domain');
  });

  it('rejects forbidden artifacts and unexpected entries in ZIP and npm tarballs', () => {
    expect(() =>
      assertSafeArchiveEntries(['synod.exe', 'synod.db'], ['synod.exe']),
    ).toThrow(/Forbidden artifact/);
    expect(() =>
      assertSafeArchiveEntries(['package/synod.exe', 'package/.env'], ['package/synod.exe']),
    ).toThrow(/Forbidden artifact/);
    expect(() =>
      assertSafeArchiveEntries(['synod.exe', 'node_modules/foo.js'], ['synod.exe']),
    ).toThrow(/Forbidden artifact/);
    expect(() =>
      assertSafeArchiveEntries(['package/package.json', 'package/apps/web/main.tsx'], ['package/package.json']),
    ).toThrow(/Forbidden artifact/);
    expect(() =>
      assertSafeArchiveEntries(['synod.exe', 'extra.txt'], ['synod.exe']),
    ).toThrow(/Unexpected extra entries/);
  });

  it('packages matching ZIP, npm tarball & SHA-256 checksums, blocks stale binaries, and cleans staging', () => {
    const sandbox = mkdtempSync(path.join(os.tmpdir(), 'synod-pkg-test-'));
    try {
      const fakeRepo = path.join(sandbox, 'repo');
      const srcDir = path.join(fakeRepo, 'apps', 'web');
      const cliBinDir = path.join(fakeRepo, 'packages', 'cli', 'bin');
      const binDir = path.join(fakeRepo, 'bin');
      const outDir = path.join(sandbox, 'out');
      mkdirSync(srcDir, { recursive: true });
      mkdirSync(cliBinDir, { recursive: true });
      mkdirSync(binDir, { recursive: true });

      writeFileSync(path.join(fakeRepo, 'package.json'), JSON.stringify({ name: 'synod', private: true, version: '0.1.0' }));
      writeFileSync(path.join(fakeRepo, 'LICENSE-MIT'), 'MIT test license');
      writeFileSync(path.join(fakeRepo, 'LICENSE-APACHE'), 'Apache test license');
      copyFileSync(path.join(repoRoot, 'packages', 'cli', 'package.json'), path.join(fakeRepo, 'packages', 'cli', 'package.json'));
      copyFileSync(path.join(repoRoot, 'packages', 'cli', 'README.md'), path.join(fakeRepo, 'packages', 'cli', 'README.md'));
      copyFileSync(path.join(repoRoot, 'packages', 'cli', 'bin', 'synod.cjs'), path.join(cliBinDir, 'synod.cjs'));

      const sourceFile = path.join(srcDir, 'main.tsx');
      writeFileSync(sourceFile, 'console.log("source");');
      const fakeExe = path.join(binDir, 'synod.exe');
      writeFileSync(fakeExe, 'MZ-fake-pe-binary-for-packaging-parity');

      const nowSec = Math.floor(Date.now() / 1000);
      utimesSync(fakeExe, nowSec - 120, nowSec - 120);
      utimesSync(sourceFile, nowSec, nowSec);

      expect(() =>
        packageWindowsRelease({
          repoRoot: fakeRepo,
          binaryPath: fakeExe,
          outDir,
          checkFreshness: true,
        }),
      ).toThrow(/Refusing to package stale executable/);

      utimesSync(fakeExe, nowSec + 10, nowSec + 10);
      const result = packageWindowsRelease({
        repoRoot: fakeRepo,
        binaryPath: fakeExe,
        outDir,
        checkFreshness: true,
      });

      const expectedExeHash = sha256File(fakeExe);
      expect(result.zipName).toBe('synod-v0.1.0-windows-x64.zip');
      expect(result.binarySha256).toBe(expectedExeHash);
      expect(result.zipExecutableSha256).toBe(expectedExeHash);
      expect(existsSync(result.zipPath)).toBe(true);
      expect(existsSync(result.sumsPath)).toBe(true);
      expect(result.entries).toEqual([
        'LICENSE-APACHE',
        'LICENSE-MIT',
        'README.txt',
        'THIRD_PARTY_NOTICES.txt',
        'synod.exe',
      ]);
      expect(listZipEntries(result.zipPath).sort()).toEqual(result.entries);

      expect(result.npm).not.toBeNull();
      expect(result.npm.filename).toBe('dhyairya1710-synod-0.1.0.tgz');
      expect(result.npm.executableSha256).toBe(expectedExeHash);
      expect(existsSync(result.npm.tarballPath)).toBe(true);
      expect(existsSync(result.npm.npmSumsPath)).toBe(true);
      expect(result.npm.entries).toEqual([
        'package/LICENSE-APACHE',
        'package/LICENSE-MIT',
        'package/README.md',
        'package/THIRD_PARTY_NOTICES.txt',
        'package/bin/synod.cjs',
        'package/package.json',
        'package/vendor/win32-x64/synod.exe',
      ]);
      expect(listTarEntries(result.npm.tarballPath).sort()).toEqual(result.npm.entries);

      // Verify clean staging cleanup in packages/cli/
      expect(existsSync(path.join(fakeRepo, 'packages', 'cli', 'vendor'))).toBe(false);
      expect(existsSync(path.join(fakeRepo, 'packages', 'cli', 'LICENSE-MIT'))).toBe(false);

      expect(verifySha256Sums(result.sumsPath, outDir)).toEqual([
        { fileName: 'synod-v0.1.0-windows-x64.zip', sha256: result.sha256 },
      ]);
      expect(verifySha256Sums(result.npm.npmSumsPath, outDir)).toEqual([
        { fileName: 'dhyairya1710-synod-0.1.0.tgz', sha256: result.npm.sha256 },
      ]);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  }, 120000);
});
