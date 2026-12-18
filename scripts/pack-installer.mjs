import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readWindowsRelease } from './pack-launcher.mjs';
import { sha256File, verifySha256Sums } from './package-release.mjs';

export function packInstaller(dir, wixBin) {
  const { version, exe, licenses, zipSha256 } = readWindowsRelease(dir);
  const filename = `synod-v${version}-windows-x64.msi`;
  const stage = mkdtempSync(path.join(os.tmpdir(), 'synod-msi-'));
  try {
    writeFileSync(path.join(stage, 'synod.exe'), exe);
    for (const [file, contents] of licenses) writeFileSync(path.join(stage, file), contents);

    const source = path.resolve(import.meta.dirname, '../packaging/windows/synod.wxs');
    const options = { cwd: stage, windowsHide: true, stdio: 'inherit' };
    execFileSync(path.resolve(wixBin, 'candle.exe'),
      ['-nologo', '-arch', 'x64', `-dVersion=${version}`, source], options);
    execFileSync(path.resolve(wixBin, 'light.exe'),
      ['-nologo', '-spdb', '-out', filename, 'synod.wixobj'], options);

    const destination = path.resolve(dir, filename);
    copyFileSync(path.join(stage, filename), destination);
    const msiSha256 = sha256File(destination);
    const checksums = path.resolve(dir, 'MSI_SHA256SUMS.txt');
    writeFileSync(checksums, `${msiSha256} *${filename}\n`, 'utf8');
    verifySha256Sums(checksums);
    return { filename, zipSha256, exeSha256: sha256File(path.join(stage, 'synod.exe')), msiSha256 };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.relative(import.meta.filename, process.argv[1]) === '') {
  try {
    if (process.argv.length !== 6 || process.argv[2] !== '--release-dir' || process.argv[4] !== '--wix-bin') {
      throw new Error('Usage: node scripts/pack-installer.mjs --release-dir <folder> --wix-bin <folder>');
    }
    console.log(JSON.stringify(packInstaller(process.argv[3], process.argv[5]), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
