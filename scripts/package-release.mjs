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
    '=================================================',
    '',
    'Synod is a local-first AI workspace powered by a single native executable (`synod.exe`)',
    'with an embedded browser interface. No Node.js or Electron installation is required.',
    '',
    '1. Verify Your Download (Recommended)',
    '-----------------------------------',
    'In PowerShell inside the folder containing the downloaded files:',
    `  Get-FileHash .\\synod-v${version}-windows-x64.zip -Algorithm SHA256`,
    'Compare the printed hash with the value in SHA256SUMS.txt.',
    '',
    '2. Installation',
    '---------------',
    'Extract all files from the zip archive into a permanent folder outside your downloads or',
    'AppData folders, for example:',
    '  C:\\Users\\<you>\\Tools\\Synod\\',
    '',
    '3. Configure Your AI Model Provider',
    '-----------------------------------',
    'Synod connects to any OpenAI-compatible Chat Completions endpoint configured via host',
    'environment variables before running `synod.exe ui`. API keys stay on your machine and',
    'are never sent to the browser UI.',
    '',
    'Example A - Local Ollama server (no API key needed):',
    '  $env:SYNOD_CHAT_URL = "http://127.0.0.1:11434/v1/chat/completions"',
    '  $env:SYNOD_CHAT_MODEL = "llama3.2"',
    '  .\\synod.exe ui',
    '',
    'Example B - Local LM Studio server:',
    '  $env:SYNOD_CHAT_URL = "http://127.0.0.1:1234/v1/chat/completions"',
    '  $env:SYNOD_CHAT_MODEL = "local-model"',
    '  .\\synod.exe ui',
    '',
    'Example C - Remote OpenAI-compatible API:',
    '  $env:SYNOD_CHAT_URL = "https://api.openai.com/v1/chat/completions"',
    '  $env:SYNOD_CHAT_KEY = "sk-..."',
    '  $env:SYNOD_CHAT_MODEL = "gpt-4o-mini"',
    '  .\\synod.exe ui',
    '',
    'Optional settings:',
    '  SYNOD_CHAT_STREAM=1|0        Enable (default 1) or disable SSE streaming.',
    '  .\\synod.exe ui --port 4310   Bind a fixed loopback port.',
    '  .\\synod.exe ui --no-open     Print the origin without opening a browser tab.',
    '',
    'Press Ctrl+C in the terminal window to stop the local Synod server cleanly.',
    '',
    '4. Local Data Storage Locations (Windows)',
    '-----------------------------------------',
    '  Web conversations SQLite DB:   %LOCALAPPDATA%\\synod\\chat-v1\\',
    '  Web model preference store:    %LOCALAPPDATA%\\synod\\web-v1\\',
    '  CLI run state database (--db): %XDG_DATA_HOME%\\synod\\synod.db or %HOME%\\.local\\share\\synod\\synod.db',
    '',
    'Important: Do not launch synod.exe from inside %LOCALAPPDATA% or above %LOCALAPPDATA%;',
    'run it from your user home directory, install folder, or a project folder.',
    '',
    '5. Troubleshooting & Known Limitations',
    '--------------------------------------',
    '- Windows Defender SmartScreen: This Developer Preview binary is unsigned. Inspect',
    '  SHA256SUMS.txt before choosing "More info -> Run anyway" if SmartScreen prompts.',
    '- "Session not authorized" / 401: One-time ?ticket=... URLs expire on first use or restart.',
    '  Stop synod.exe (Ctrl+C), run `synod.exe ui` again, and open the fresh URL.',
    '- Database busy: Only one `synod.exe ui` process should use the same local chat store.',
    '- Developer Preview Scope: Local AI Chat, session auth, SQLite persistence, and model',
    '  preferences are ready for preview. Native browser multi-agent orchestration and browser',
    '  IDE workspace controls are actively progressing and documented in RELEASE_NOTES.md.',
    '',
    'License: MIT OR Apache-2.0 (see LICENSE-MIT, LICENSE-APACHE, and THIRD_PARTY_NOTICES.txt).',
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

    const zipHash = sha256File(zipPath);
    writeFileSync(sumsPath, `${zipHash} *${zipName}\n`, 'utf8');

    return {
      version,
      zipName,
      zipPath,
      sumsPath,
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
