import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_REPO_ROOT = path.resolve(import.meta.dirname, '..');

const BUNDLED_FRONTEND_PACKAGES = [
  'react',
  'react-dom',
  'react-markdown',
  'lucide-react',
  'diff',
  '@xterm/xterm',
  '@xterm/addon-fit',
  '@fontsource-variable/bricolage-grotesque',
  '@fontsource-variable/geist',
  '@fontsource-variable/jetbrains-mono',
  '@fontsource-variable/plus-jakarta-sans',
];

const FORBIDDEN_ENTRY_PATTERNS = [
  /\.db($|-wal|-shm)/i,
  /\.sqlite/i,
  /^\.?env(\.|$)/i,
  /\.synod/i,
  /\.(pem|key|p12)$/i,
  /node_modules/i,
  /^target\//i,
  /^dist\//i,
  /electron/i,
  /\.(pdb|log|tsbuildinfo)$/i,
];

export function readPackageVersion(repoRoot = DEFAULT_REPO_ROOT) {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  return pkg.version || '0.1.0';
}

export function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex').toLowerCase();
}

export function verifySha256Sums(sumsFilePath, baseDir = path.dirname(sumsFilePath)) {
  const content = readFileSync(sumsFilePath, 'utf8');
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    throw new Error(`Checksum file is empty: ${sumsFilePath}`);
  }
  const results = [];
  for (const line of lines) {
    const match = line.match(/^([a-f0-9]{64})\s+[* ]?(.+)$/i);
    if (!match) {
      throw new Error(`Invalid SHA256SUMS line: ${line}`);
    }
    const [, expectedHash, fileName] = match;
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(fileName)) throw new Error('Invalid checksum filename.');
    const targetPath = path.join(baseDir, fileName);
    if (!existsSync(targetPath)) {
      throw new Error(`Checksum target missing: ${targetPath}`);
    }
    const actualHash = sha256File(targetPath);
    if (actualHash !== expectedHash.toLowerCase()) {
      throw new Error(`Checksum mismatch for ${fileName}: expected ${expectedHash}, got ${actualHash}`);
    }
    results.push({ fileName, sha256: actualHash });
  }
  return results;
}

export function findNewestSourceMtime(repoRoot = DEFAULT_REPO_ROOT) {
  const roots = [
    path.join(repoRoot, 'apps', 'web'),
    path.join(repoRoot, 'packages', 'ui'),
    path.join(repoRoot, 'packages', 'shared'),
    path.join(repoRoot, 'engine', 'crates'),
    path.join(repoRoot, 'package.json'),
    path.join(repoRoot, 'vite.config.ts'),
  ];

  let newestMs = 0;
  let newestFile = null;

  const visit = (target) => {
    if (!existsSync(target)) return;
    const st = statSync(target);
    if (st.isDirectory()) {
      for (const entry of readdirSync(target, { withFileTypes: true })) {
        if (entry.name === 'target' || entry.name === 'node_modules' || entry.name === '.git') continue;
        visit(path.join(target, entry.name));
      }
      return;
    }
    if (st.mtimeMs > newestMs) {
      newestMs = st.mtimeMs;
      newestFile = target;
    }
  };

  for (const root of roots) visit(root);
  return { newestMs, newestFile };
}

export function generateReadmeTxt(version) {
  return [
    `Synod v${version} Developer Preview (Windows x64)`,
    '',
    'After installing the MSI or npm package, open fresh PowerShell and run synod.',
    'If PowerShell blocks the npm script, type synod.cmd. Leave the policy unchanged.',
    'For portable use, extract all five ZIP files and run .\\synod.exe in this folder.',
    'A browser opens automatically. Keep PowerShell open. Press Ctrl+C to stop.',
    'If needed, run .\\synod.exe ui --no-open and use the private link once.',
    'Do not share that link. Restart Synod for a fresh link after a refresh.',
    '',
    'Choose Set up model, then OpenAI Codex or a local server such as Ollama.',
    'Select a model and save it. Codex uses the CLI login and sends chat history to OpenAI.',
    'A listing check does not send a chat. Send a short message to verify replies.',
    'Restart Synod and select your conversation in the sidebar to continue.',
    '',
    'Repository tasks',
    'Open project selects a trusted Git root. Tasks start at the latest local commit.',
    'Choose an installed agent or a local model. Your provider receives task context.',
    'Use trusted CLIs only. Online runners have your Windows user permissions.',
    'Guided tasks use isolated Node tests. Unattended execution is disabled.',
    'Review paths before approving and inspect the diff before creating a local branch.',
    'Use Activity to inspect check output and Usage for estimated token consumption.',
    '',
    'Experimental single-file workflow',
    'Run .\\synod.exe ui --workspace "C:\\Projects\\example" with a trusted folder.',
    'Choose Single file and select one UTF-8 file up to 32 KiB. Starting a workflow sends',
    'the file, path and task to your provider. Review the diff before approving.',
    'Verification checks bytes, SHA-256 and optional JSON syntax. No tests run.',
    'Keep backups. Approved writes are in place and can be interrupted.',
    '',
    'Advanced setup',
    'The default provider is http://127.0.0.1:11434/v1/chat/completions.',
    'For another compatible provider, set SYNOD_CHAT_URL to the full HTTPS chat',
    'completions URL and SYNOD_CHAT_KEY if needed in the launching environment.',
    'Restart Synod after changing them. Only use providers you trust. They receive',
    'sent messages and may charge for requests. No model is included.',
    '',
    'Chat history is stored locally under %LOCALAPPDATA%\\synod\\chat-v1\\.',
    'The model ID is saved separately under %LOCALAPPDATA%\\synod\\web-v1\\.',
    'Close any other instance before opening the same profile.',
    '',
    'See LICENSE-MIT, LICENSE-APACHE and THIRD_PARTY_NOTICES.txt.',
    '',
  ].join('\r\n');
}

export function generateThirdPartyNotices(repoRoot = DEFAULT_REPO_ROOT) {
  const pkgLockPath = path.join(repoRoot, 'package-lock.json');
  const cargoLockPath = path.join(repoRoot, 'engine', 'Cargo.lock');

  const lines = [
    'SYNOD THIRD-PARTY SOFTWARE NOTICES',
    '==================================',
    '',
    'Synod itself is dual-licensed under MIT OR Apache-2.0.',
    'The synod.exe executable embeds static frontend assets and statically linked Rust crates,',
    'including bundled SQLite (Public Domain via libsqlite3-sys).',
    '',
    '1. Embedded Frontend Dependencies (from package-lock.json)',
    '----------------------------------------------------------',
  ];

  if (existsSync(pkgLockPath)) {
    const pkgLock = JSON.parse(readFileSync(pkgLockPath, 'utf8'));
    const packages = pkgLock.packages || {};
    for (const pkgName of BUNDLED_FRONTEND_PACKAGES) {
      const meta = packages[`node_modules/${pkgName}`];
      if (meta) {
        lines.push(`- ${pkgName} ${meta.version} (${meta.license || 'See upstream package'})`);
      }
    }
  } else {
    lines.push('- (package-lock.json not present when generating notices)');
  }

  lines.push('', '2. Rust Crates (from engine/Cargo.lock)', '---------------------------------------');

  if (existsSync(cargoLockPath)) {
    const cargoLock = readFileSync(cargoLockPath, 'utf8');
    const crateMatches = [
      ...cargoLock.matchAll(/\[\[package\]\]\r?\nname = "([^"]+)"\r?\nversion = "([^"]+)"/g),
    ]
      .map((m) => ({ name: m[1], version: m[2] }))
      .filter((c) => !c.name.startsWith('synod-'));
    lines.push(`Total third-party Cargo packages in lockfile: ${crateMatches.length}`);
    lines.push('Notable bundled / C / Unicode components: libsqlite3-sys + SQLite (Public Domain), icu_* (Unicode-3.0), windows-* / winapi.');
    lines.push('');
    for (const crate of crateMatches) {
      lines.push(`- ${crate.name} ${crate.version}`);
    }
  } else {
    lines.push('- (engine/Cargo.lock not present when generating notices)');
  }

  lines.push('');
  return lines.join('\r\n');
}

export function assertSafeArchiveEntries(entries, expectedNames) {
  const normalized = entries.map((e) => e.replace(/\\/g, '/').replace(/^\/+/, ''));
  for (const entry of normalized) {
    for (const pattern of FORBIDDEN_ENTRY_PATTERNS) {
      if (pattern.test(entry)) {
        throw new Error(`Forbidden artifact detected in release archive: ${entry}`);
      }
    }
  }
  const actualSet = new Set(normalized);
  for (const required of expectedNames) {
    if (!actualSet.has(required)) {
      throw new Error(`Missing required release entry: ${required}`);
    }
  }
  if (actualSet.size !== expectedNames.length) {
    const extras = [...actualSet].filter((name) => !expectedNames.includes(name));
    throw new Error(`Unexpected extra entries in release archive: ${extras.join(', ')}`);
  }
  return [...actualSet].sort();
}

function createZipFromDir(stagingDir, zipPath) {
  if (process.platform === 'win32') {
    const psScript = [
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      `if (Test-Path -LiteralPath '${zipPath.replace(/'/g, "''")}') { Remove-Item -LiteralPath '${zipPath.replace(/'/g, "''")}' -Force }`,
      `[System.IO.Compression.ZipFile]::CreateFromDirectory('${stagingDir.replace(/'/g, "''")}', '${zipPath.replace(/'/g, "''")}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`,
    ].join('; ');
    const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      stdio: 'pipe',
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      throw new Error(`Failed to create zip archive: ${res.stderr || res.stdout || res.status}`);
    }
    return;
  }

  const res = spawnSync('zip', ['-r', '-q', zipPath, '.'], {
    cwd: stagingDir,
    stdio: 'pipe',
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`Failed to create zip archive with zip: ${res.stderr || res.stdout || res.status}`);
  }
}

export function listZipEntries(zipPath) {
  if (process.platform === 'win32') {
    const psScript = [
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      `$z = [System.IO.Compression.ZipFile]::OpenRead('${zipPath.replace(/'/g, "''")}')`,
      'try { $z.Entries | ForEach-Object { $_.FullName } } finally { $z.Dispose() }',
    ].join('; ');
    const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      stdio: 'pipe',
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      throw new Error(`Failed to inspect zip entries: ${res.stderr || res.stdout || res.status}`);
    }
    return res.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }

  const res = spawnSync('unzip', ['-Z1', zipPath], { stdio: 'pipe', encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`Failed to inspect zip entries: ${res.stderr || res.stdout || res.status}`);
  }
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function extractZipEntrySha256(zipPath, entryName) {
  if (process.platform === 'win32') {
    const psScript = [
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      `$z = [System.IO.Compression.ZipFile]::OpenRead('${zipPath.replace(/'/g, "''")}')`,
      `try { $e = $z.GetEntry('${entryName.replace(/'/g, "''")}'); if (-not $e) { throw 'Missing entry' }; $s = $e.Open(); try { $sha = [System.Security.Cryptography.SHA256]::Create(); try { ([BitConverter]::ToString($sha.ComputeHash($s)) -replace '-','').ToLowerInvariant() } finally { $sha.Dispose() } } finally { $s.Dispose() } } finally { $z.Dispose() }`,
    ].join('; ');
    const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      stdio: 'pipe',
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      throw new Error(`Failed to hash zip entry ${entryName}: ${res.stderr || res.stdout || res.status}`);
    }
    return res.stdout.trim().toLowerCase();
  }

  const res = spawnSync('unzip', ['-p', zipPath, entryName], {
    stdio: 'pipe',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`Failed to extract zip entry ${entryName}: ${res.stderr?.toString() || res.status}`);
  }
  return createHash('sha256').update(res.stdout).digest('hex');
}

export function packageWindowsRelease(options = {}) {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const version = options.version ?? readPackageVersion(repoRoot);
  const binaryPath = options.binaryPath ?? path.join(repoRoot, 'engine', 'target', 'release', 'synod.exe');
  const outDir = options.outDir ?? path.join(repoRoot, 'release');
  const checkFreshness = options.checkFreshness ?? true;

  if (!existsSync(binaryPath)) {
    throw new Error(
      `Release binary not found at ${binaryPath}. Run \`npm run build:embedded -- --release\` before packaging.`,
    );
  }

  const binaryStat = statSync(binaryPath);
  if (!binaryStat.isFile() || binaryStat.size === 0) {
    throw new Error(`Release binary is empty or invalid: ${binaryPath}`);
  }

  if (checkFreshness) {
    const { newestMs, newestFile } = findNewestSourceMtime(repoRoot);
    if (newestMs > binaryStat.mtimeMs) {
      throw new Error(
        `Refusing to package stale executable (${binaryPath}). Newer source file exists: ${newestFile}. ` +
          'Run `npm run build:embedded -- --release` first or pass --allow-stale for local dry-runs.',
      );
    }
  }

  const licenseMitPath = path.join(repoRoot, 'LICENSE-MIT');
  const licenseApachePath = path.join(repoRoot, 'LICENSE-APACHE');
  if (!existsSync(licenseMitPath) || !existsSync(licenseApachePath)) {
    throw new Error('Missing LICENSE-MIT or LICENSE-APACHE in repository root.');
  }

  mkdirSync(outDir, { recursive: true });
  const zipName = `synod-v${version}-windows-x64.zip`;
  const zipPath = path.join(outDir, zipName);
  const sumsPath = path.join(outDir, 'SHA256SUMS.txt');
  const stagingDir = mkdtempSync(path.join(os.tmpdir(), 'synod-release-stage-'));

  try {
    copyFileSync(binaryPath, path.join(stagingDir, 'synod.exe'));
    writeFileSync(path.join(stagingDir, 'README.txt'), generateReadmeTxt(version), 'utf8');
    copyFileSync(licenseMitPath, path.join(stagingDir, 'LICENSE-MIT'));
    copyFileSync(licenseApachePath, path.join(stagingDir, 'LICENSE-APACHE'));
    writeFileSync(path.join(stagingDir, 'THIRD_PARTY_NOTICES.txt'), generateThirdPartyNotices(repoRoot), 'utf8');

    createZipFromDir(stagingDir, zipPath);

    const expectedEntries = ['LICENSE-APACHE', 'LICENSE-MIT', 'README.txt', 'THIRD_PARTY_NOTICES.txt', 'synod.exe'];
    const entries = assertSafeArchiveEntries(listZipEntries(zipPath), expectedEntries);

    const binarySha256 = sha256File(binaryPath);
    if (extractZipEntrySha256(zipPath, 'synod.exe') !== binarySha256) {
      throw new Error('Archived executable differs from the release build.');
    }
    const zipHash = sha256File(zipPath);
    writeFileSync(sumsPath, `${zipHash} *${zipName}\n`, 'utf8');

    return {
      version,
      zipName,
      zipPath,
      sumsPath,
      binarySha256,
      sha256: zipHash,
      sizeBytes: statSync(zipPath).size,
      binarySizeBytes: binaryStat.size,
      entries,
    };
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--allow-stale') {
      opts.checkFreshness = false;
    } else if (arg === '--version' && argv[i + 1]) {
      opts.version = argv[++i];
    } else if (arg === '--binary' && argv[i + 1]) {
      opts.binaryPath = path.resolve(argv[++i]);
    } else if (arg === '--out-dir' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i]);
    }
  }
  return opts;
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  (process.platform === 'win32'
    ? path.resolve(process.argv[1]).toLowerCase() === path.resolve(import.meta.filename).toLowerCase()
    : path.resolve(process.argv[1]) === path.resolve(import.meta.filename));

if (isEntrypoint) {
  try {
    const result = packageWindowsRelease(parseCliArgs(process.argv.slice(2)));
    console.log(`Packaged ${result.zipName} (${result.sizeBytes} bytes)`);
    console.log(`Entries: ${result.entries.join(', ')}`);
    console.log(`SHA256: ${result.sha256}`);
    console.log(`Checksums: ${result.sumsPath}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
