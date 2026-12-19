// Independent, post-review type check of the benchmark fixtures. No project
// config, npm scripts, user modules or candidate JavaScript are loaded.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import ts from 'typescript';

const options = {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], types: [],
  strict: true, noEmit: true, allowImportingTsExtensions: true, skipLibCheck: true,
};
const lib = dirname(resolve(ts.getDefaultLibFilePath(options)));
const files = new Map();
const ids = new Map();
for (const dir of process.argv.slice(2)) {
  for (const name of readdirSync(dir).filter(n => /^(agy|codex)-typescript-(synod|direct)-\d+\.json$/.test(n))) {
    const entry = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    if (!entry.passed) continue;
    const repo = resolve(entry.repo);
    const tree = entry.checks.at(-1).tree;
    if (dirname(dirname(repo)) !== resolve(tmpdir()) || basename(repo) !== 'Reading list' ||
        !/^Synod-Bench-[\w-]+$/.test(basename(dirname(repo))) || !/^[0-9a-f]{40}$/.test(tree)) {
      throw new Error('Expected a disposable benchmark repository');
    }
    const key = basename(dir) + '/' + basename(name, '.json');
    const folder = resolve('virtual', 'trial-' + ids.size);
    ids.set(folder, key);
    for (const path of ['page.ts', 'query.ts']) {
      const source = execFileSync('git', ['--no-optional-locks', '-C', repo, 'show', tree+':src/'+path], { encoding: 'utf8' });
      files.set(join(folder, path), source);
    }
  }
}
if (ids.size === 0) throw new Error('No reviewed TypeScript samples');
function read(path) {
  const full = resolve(path);
  if (files.has(full)) return files.get(full);
  if (dirname(full) === lib && /^lib\.[a-z0-9.]+\.d\.ts$/.test(basename(full))) return ts.sys.readFile(full);
}
const host = {
  ...ts.createCompilerHost(options),
  getSourceFile(path, lang) {
    const text = read(path);
    return text === undefined ? undefined : ts.createSourceFile(path, text, lang);
  },
  readFile: read,
  fileExists: path => read(path) !== undefined,
  directoryExists: path => ids.has(resolve(path)) || resolve(path) === lib,
  readDirectory: () => [],
  getDirectories: () => [],
  realpath: path => path,
  writeFile() { throw new Error('No output allowed'); },
};
const program = ts.createProgram([...files.keys()], options, host);
const diagnostics = ts.getPreEmitDiagnostics(program).map(d => ({
  sample: d.file ? ids.get(dirname(resolve(d.file.fileName))) ?? 'library' : 'global',
  code: d.code,
}));
console.log(JSON.stringify({ typescript: ts.version, samples: ids.size, diagnostics }));
process.exitCode = diagnostics.length ? 1 : 0;
