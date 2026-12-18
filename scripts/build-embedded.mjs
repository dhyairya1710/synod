import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..');

function keyMatch(a, b, platform = process.platform) {
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function getEnvValue(env, name, platform = process.platform) {
  if (!env) return undefined;
  for (const [key, value] of Object.entries(env)) {
    if (keyMatch(key, name, platform)) {
      return value;
    }
  }
  return undefined;
}

export function setEnvValue(env, name, value, platform = process.platform) {
  let targetKey = name;
  for (const key of Object.keys(env)) {
    if (keyMatch(key, name, platform)) {
      if (targetKey === name) targetKey = key;
      if (key !== targetKey) delete env[key];
    }
  }
  if (value === undefined) {
    delete env[targetKey];
  } else {
    env[targetKey] = value;
  }
  return env;
}

/**
 * Merge environment objects without creating duplicate case-insensitive keys on Windows.
 */
export function mergeEnv(baseEnv, extraEnv = {}, platform = process.platform) {
  const merged = {};
  const keyIndex = new Map();

  const assign = (source) => {
    if (!source) return;
    for (const [key, value] of Object.entries(source)) {
      const norm = platform === 'win32' ? key.toLowerCase() : key;
      const existingKey = keyIndex.get(norm);
      if (existingKey && existingKey !== key) {
        delete merged[existingKey];
      }
      if (value === undefined) {
        keyIndex.delete(norm);
        delete merged[key];
      } else {
        keyIndex.set(norm, key);
        merged[key] = value;
      }
    }
  };

  assign(baseEnv);
  assign(extraEnv);
  return merged;
}

function normalizePathEntry(dir, platform = process.platform) {
  const unquoted = dir.trim().replace(/^"(.*)"$/, '$1');
  if (!unquoted) return '';
  const root = (platform === 'win32' ? path.win32 : path.posix).parse(unquoted).root;
  const trimmed =
    unquoted.length > root.length ? unquoted.replace(/[\\/]+$/, '') : unquoted;
  return platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

export function prependPath(env, dirs, platform = process.platform) {
  const sep = platform === 'win32' ? ';' : ':';
  const existingRaw = getEnvValue(env, 'PATH', platform) ?? '';
  const existing = existingRaw ? existingRaw.split(sep).filter(Boolean) : [];
  const existingSet = new Set(existing.map((d) => normalizePathEntry(d, platform)).filter(Boolean));
  const additions = [];

  for (const dir of dirs) {
    if (!dir) continue;
    const norm = normalizePathEntry(dir, platform);
    if (norm && !existingSet.has(norm)) {
      existingSet.add(norm);
      additions.push(dir);
    }
  }

  return setEnvValue(env, 'PATH', [...additions, ...existing].join(sep), platform);
}

export function appendPath(env, dirs, platform = process.platform) {
  const sep = platform === 'win32' ? ';' : ':';
  const existingRaw = getEnvValue(env, 'PATH', platform) ?? '';
  const existing = existingRaw ? existingRaw.split(sep).filter(Boolean) : [];
  const existingSet = new Set(existing.map((d) => normalizePathEntry(d, platform)).filter(Boolean));
  const additions = [];

  for (const dir of dirs) {
    if (!dir) continue;
    const norm = normalizePathEntry(dir, platform);
    if (norm && !existingSet.has(norm)) {
      existingSet.add(norm);
      additions.push(dir);
    }
  }

  return setEnvValue(env, 'PATH', [...existing, ...additions].join(sep), platform);
}

export function ensureShellOnPath(env, options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return env;
  const pathExists = options.pathExists ?? existsSync;
  if (findExecutableOnPath(['sh.exe', 'sh'], env, { platform, pathExists })) {
    return env;
  }
  const localAppData = getEnvValue(env, 'LOCALAPPDATA', platform);
  const programFiles = getEnvValue(env, 'ProgramFiles', platform) || 'C:\\Program Files';
  const programFilesX86 = getEnvValue(env, 'ProgramFiles(x86)', platform) || 'C:\\Program Files (x86)';
  const gitBins = [
    localAppData ? path.win32.join(localAppData, 'Programs', 'Git', 'bin') : null,
    path.win32.join(programFiles, 'Git', 'bin'),
    path.win32.join(programFilesX86, 'Git', 'bin'),
  ].filter((dir) => dir && pathExists(path.win32.join(dir, 'sh.exe')));
  return gitBins.length > 0 ? appendPath(env, [gitBins[0]], platform) : env;
}

export function findExecutableOnPath(names, env, options = {}) {
  const platform = options.platform ?? process.platform;
  const pathExists = options.pathExists ?? existsSync;
  const sep = platform === 'win32' ? ';' : ':';
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const pathValue = getEnvValue(env, 'PATH', platform) ?? '';

  for (const rawDir of pathValue.split(sep)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    for (const name of names) {
      const candidate = pathMod.join(dir, name);
      if (pathExists(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function resolveCargo(env = process.env, options = {}) {
  const platform = options.platform ?? process.platform;
  const pathExists = options.pathExists ?? existsSync;
  const homeDir = options.homeDir ?? os.homedir();
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const cargoNames = platform === 'win32' ? ['cargo.exe', 'cargo.cmd', 'cargo'] : ['cargo'];

  const explicitCargo = getEnvValue(env, 'CARGO', platform);
  if (explicitCargo) {
    if (pathExists(explicitCargo)) {
      return { executable: explicitCargo, binDir: pathMod.dirname(explicitCargo), fromPath: true };
    }
    const onPathFromExplicit = findExecutableOnPath([explicitCargo], env, { platform, pathExists });
    if (onPathFromExplicit) {
      return { executable: onPathFromExplicit, binDir: pathMod.dirname(onPathFromExplicit), fromPath: true };
    }
  }

  const onPath = findExecutableOnPath(cargoNames, env, { platform, pathExists });
  if (onPath) {
    return { executable: onPath, binDir: pathMod.dirname(onPath), fromPath: true };
  }

  const candidateBins = [];
  const cargoHome = getEnvValue(env, 'CARGO_HOME', platform);
  if (cargoHome) {
    candidateBins.push(pathMod.join(cargoHome, 'bin'));
  }
  if (platform === 'win32') {
    const userProfile = getEnvValue(env, 'USERPROFILE', platform);
    if (userProfile) {
      candidateBins.push(pathMod.join(userProfile, '.cargo', 'bin'));
    }
  }
  if (homeDir) {
    candidateBins.push(pathMod.join(homeDir, '.cargo', 'bin'));
  }

  for (const binDir of candidateBins) {
    for (const name of cargoNames) {
      const candidate = pathMod.join(binDir, name);
      if (pathExists(candidate)) {
        return { executable: candidate, binDir, fromPath: false };
      }
    }
  }

  throw new Error(
    "Could not locate 'cargo' executable. Searched PATH/Path, CARGO_HOME/bin, and ~/.cargo/bin. " +
      'Install Rust via https://rustup.rs/ or set CARGO_HOME / PATH.',
  );
}

function hasMsvcBuildTools(env, { platform, pathExists }) {
  if (getEnvValue(env, 'VCINSTALLDIR', platform) || getEnvValue(env, 'VCToolsInstallDir', platform)) {
    return true;
  }
  if (findExecutableOnPath(['cl.exe'], env, { platform, pathExists })) {
    return true;
  }
  const programFilesX86 = getEnvValue(env, 'ProgramFiles(x86)', platform) || 'C:\\Program Files (x86)';
  const programFiles = getEnvValue(env, 'ProgramFiles', platform) || 'C:\\Program Files';
  return [
    path.win32.join(programFilesX86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe'),
    path.win32.join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe'),
  ].some((candidate) => pathExists(candidate));
}

function hasGnuBuildTools(env, { platform, pathExists }) {
  const hasGcc = Boolean(
    findExecutableOnPath(['gcc.exe', 'x86_64-w64-mingw32-gcc.exe'], env, { platform, pathExists }),
  );
  const hasAr = Boolean(
    findExecutableOnPath(['ar.exe', 'x86_64-w64-mingw32-ar.exe', 'llvm-ar.exe'], env, { platform, pathExists }),
  );
  return hasGcc && hasAr;
}

export function rustEnv(options = {}) {
  const platform = options.platform ?? process.platform;
  const pathExists = options.pathExists ?? existsSync;
  const homeDir = options.homeDir ?? os.homedir();
  const tempDir = options.tempDir ?? os.tmpdir();
  const env = mergeEnv(options.baseEnv ?? process.env, {}, platform);

  const cargo = resolveCargo(env, { platform, pathExists, homeDir });
  if (!cargo.fromPath) {
    prependPath(env, [cargo.binDir], platform);
  }

  if (platform !== 'win32') {
    return { toolchain: null, cargo: cargo.executable, env };
  }

  const synodToolchain = getEnvValue(env, 'SYNOD_RUST_TOOLCHAIN', platform);
  const rustupToolchain = getEnvValue(env, 'RUSTUP_TOOLCHAIN', platform);
  const explicitCc = getEnvValue(env, 'CC', platform);

  if (synodToolchain || rustupToolchain || explicitCc) {
    const toolchain = synodToolchain
      ? synodToolchain.startsWith('+')
        ? synodToolchain
        : `+${synodToolchain}`
      : null;
    return { toolchain, cargo: cargo.executable, env };
  }

  if (hasMsvcBuildTools(env, { platform, pathExists })) {
    return { toolchain: null, cargo: cargo.executable, env };
  }

  if (hasGnuBuildTools(env, { platform, pathExists })) {
    return { toolchain: '+stable-gnu', cargo: cargo.executable, env };
  }

  const configuredZigDir = getEnvValue(env, 'SYNOD_ZIG_TOOLS_DIR', platform);
  const optInTempZig =
    Boolean(options.allowTempZig) ||
    getEnvValue(env, 'SYNOD_USE_TEMP_ZIG', platform) === '1' ||
    Boolean(configuredZigDir);
  const tempZigDir = path.win32.join(tempDir, 'synod-tools');
  const zigToolsDir = configuredZigDir || tempZigDir;
  const zigCc = path.win32.join(zigToolsDir, 'bin', 'zigcc.cmd');
  const zigAr = path.win32.join(zigToolsDir, 'bin', 'zigar.cmd');
  const zigDir = path.win32.join(zigToolsDir, 'zig', 'ziglang');
  const hasZigWrapper = pathExists(zigCc) && pathExists(zigAr);

  if (optInTempZig) {
    if (!hasZigWrapper) {
      throw new Error(
        `Configured Zig tooling directory (${zigToolsDir}) is missing bin\\zigcc.cmd or bin\\zigar.cmd. ` +
          'Install Visual Studio Build Tools ("Desktop development with C++"), MinGW-w64 (gcc.exe + ar.exe), or fix SYNOD_ZIG_TOOLS_DIR.',
      );
    }
    setEnvValue(env, 'CC', zigCc, platform);
    setEnvValue(env, 'AR', zigAr, platform);
    if (!getEnvValue(env, 'RUSTFLAGS', platform)) {
      setEnvValue(
        env,
        'RUSTFLAGS',
        '-C linker=rust-lld -C linker-flavor=ld.lld -C link-self-contained=yes',
        platform,
      );
    }
    prependPath(
      env,
      [path.win32.join(zigToolsDir, 'bin'), pathExists(zigDir) ? zigDir : null],
      platform,
    );
    return { toolchain: '+stable-gnu', cargo: cargo.executable, env };
  }

  const tempHint = hasZigWrapper
    ? ` Found optional local Zig wrappers at ${zigToolsDir}, which are disabled by default for distributed builds; pass --use-temp-zig or set SYNOD_USE_TEMP_ZIG=1 to opt in locally.`
    : '';

  throw new Error(
    'No Windows C compiler/linker found for building Rust native dependencies (e.g. rusqlite). ' +
      'Install Visual Studio Build Tools ("Desktop development with C++") for MSVC, ' +
      'install MinGW-w64 (gcc.exe and ar.exe on PATH) for GNU, or set CC and AR.' +
      tempHint,
  );
}

export function runCommand(command, commandArgs, extraEnv = {}) {
  let env = mergeEnv(process.env, extraEnv);
  const isWinNpm = process.platform === 'win32' && command === 'npm';
  let executable =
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

  if (command === 'cargo') {
    const cargo = resolveCargo(env);
    executable = cargo.executable;
    if (!cargo.fromPath) {
      env = prependPath(env, [cargo.binDir]);
    }
  }

  const result = spawnSync(executable, finalArgs, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: false,
    env,
  });
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  (process.platform === 'win32'
    ? path.resolve(process.argv[1]).toLowerCase() === path.resolve(import.meta.filename).toLowerCase()
    : path.resolve(process.argv[1]) === path.resolve(import.meta.filename));

if (isEntrypoint) {
  const args = process.argv.slice(2);
  const release = args.includes('--release');
  const allowTempZig = args.includes('--use-temp-zig');

  console.log('1/2 Building pure browser frontend (dist/)...');
  runCommand('npm', ['run', 'build:web']);

  console.log(`2/2 Building synod-cli with embedded web UI (${release ? 'release' : 'debug'})...`);
  try {
    const { toolchain, env } = rustEnv({ allowTempZig });
    const cargoArgs = [
      ...(toolchain ? [toolchain] : []),
      'build',
      '--locked',
      '--manifest-path',
      'engine/Cargo.toml',
      '-p',
      'synod-cli',
      '--features',
      'embed-ui',
      ...(release ? ['--release'] : []),
    ];
    runCommand('cargo', cargoArgs, mergeEnv(env, { SYNOD_WEB_DIST: path.join(repoRoot, 'dist') }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
