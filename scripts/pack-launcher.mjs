import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPackageVersion, sha256File, verifySha256Sums } from './package-release.mjs';

const template = path.resolve(import.meta.dirname, '../packages/cli');
const binary = 'vendor/win32-x64/synod.exe';
const notices = ['LICENSE-APACHE', 'LICENSE-MIT', 'THIRD_PARTY_NOTICES.txt'];
const sources = ['bin/synod.cjs', 'README.md', 'package.json'];
const expectedFiles = [...sources, ...notices, binary];

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd, windowsHide: true, maxBuffer: 128 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} failed (${result.status}): ${result.stderr.toString().trim()}`);
  }
  return result.stdout;
}

function entries(archive) {
  const zip = archive.endsWith('.zip') && process.platform !== 'win32';
  const output = zip ? run('unzip', ['-Z1', archive]) : run('tar', ['-tf', archive]);
  return output.toString().trimEnd().split(/\r?\n/);
}

// Stream only individually approved names. Never extract archive paths onto the host.
function readEntry(archive, name) {
  return archive.endsWith('.zip') && process.platform !== 'win32'
    ? run('unzip', ['-p', archive, name])
    : run('tar', ['-xOf', archive, name]);
}

export function checkFiles(actual, expected) {
  if (actual.length !== expected.length || expected.some((name) => !actual.includes(name))) {
    throw new Error(`Unexpected archive contents: ${actual.join(', ')}`);
  }
}

export function checkWindowsX64(exe) {
  const pe = exe.length >= 64 ? exe.readUInt32LE(0x3c) : 0;
  if (pe < 64 || pe + 6 > exe.length || exe.readUInt16LE(0) !== 0x5a4d ||
      exe.readUInt32LE(pe) !== 0x4550 || exe.readUInt16LE(pe + 4) !== 0x8664) {
    throw new Error('Expected a Windows x64 PE executable in the release ZIP.');
  }
}

export function readWindowsRelease(dir) {
  const version = readPackageVersion();
  const zipName = `synod-v${version}-windows-x64.zip`;
  const zipPath = path.resolve(dir, zipName);
  const sums = verifySha256Sums(path.resolve(dir, 'SHA256SUMS.txt'));
  const zip = sums.find((entry) => entry.fileName === zipName);
  if (!zip) throw new Error(`Missing checksum for ${zipName}`);
  checkFiles(entries(zipPath), [...notices, 'README.txt', 'synod.exe']);
  const exe = readEntry(zipPath, 'synod.exe');
  checkWindowsX64(exe);
  const licenses = notices.map((file) => [file, readEntry(zipPath, file)]);
  return { version, exe, licenses, zipSha256: zip.sha256 };
}

export function packLauncher(dir) {
  const { version, exe, licenses, zipSha256 } = readWindowsRelease(dir);
  const manifest = JSON.parse(readFileSync(path.join(template, 'package.json'), 'utf8'));
  if (manifest.version !== version || manifest.name !== '@dhyairya1710/synod') {
    throw new Error('Check the launcher package name and version against this release.');
  }

  const stage = mkdtempSync(path.join(os.tmpdir(), 'synod-cli-'));
  try {
    mkdirSync(path.join(stage, 'bin'));
    mkdirSync(path.dirname(path.join(stage, binary)), { recursive: true });
    for (const file of sources) copyFileSync(path.join(template, file), path.join(stage, file));
    for (const [file, contents] of licenses) writeFileSync(path.join(stage, file), contents);
    writeFileSync(path.join(stage, binary), exe);

    // npm.cmd is a batch file. Only a fixed command ever reaches cmd.exe.
    const output = process.platform === 'win32'
      ? run('cmd.exe', ['/d', '/c', 'npm.cmd pack --json --ignore-scripts'], stage)
      : run('npm', ['pack', '--json', '--ignore-scripts'], stage);
    const [pack] = JSON.parse(output);
    const filename = `dhyairya1710-synod-${version}.tgz`;
    if (pack.filename !== filename) throw new Error('Unexpected npm pack output');
    const archive = path.join(stage, filename);
    checkFiles(pack.files.map((file) => file.path), expectedFiles);
    checkFiles(entries(archive), expectedFiles.map((file) => `package/${file}`));
    if (!readEntry(archive, `package/${binary}`).equals(exe)) {
      throw new Error('Packed executable differs from the verified ZIP.');
    }
    const destination = path.resolve(dir, filename);
    copyFileSync(archive, destination);
    const tgzSha256 = sha256File(destination);
    const checksums = path.resolve(dir, 'NPM_SHA256SUMS.txt');
    writeFileSync(checksums, `${tgzSha256} *${filename}\n`, 'utf8');
    verifySha256Sums(checksums);
    return {
      filename, files: pack.files, zipSha256,
      exeSha256: sha256File(path.join(stage, binary)), tgzSha256,
    };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.relative(import.meta.filename, process.argv[1]) === '') {
  try {
    if (process.argv.length !== 4 || process.argv[2] !== '--release-dir') {
      throw new Error('Usage: node scripts/pack-launcher.mjs --release-dir <folder>');
    }
    console.log(JSON.stringify(packLauncher(process.argv[3]), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
