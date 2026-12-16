import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '../..');

function collectSourceFiles(dir: string, includeTests = false): string[] {
  const fullDir = path.join(repoRoot, dir);
  if (!existsSync(fullDir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
    const full = path.join(fullDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(path.join(dir, entry.name), includeTests));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      if (!includeTests && /\.test\.(ts|tsx)$/.test(entry.name)) continue;
      results.push(full);
    }
  }
  return results;
}

function readImports(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  const found: string[] = [];
  for (const match of source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
    found.push(match[1]);
  }
  return found;
}

describe('architectural package boundaries', () => {
  it('keeps packages/shared free of UI, demo, web, Electron, and Node dependencies', () => {
    for (const file of collectSourceFiles('packages/shared')) {
      const imports = readImports(file);
      for (const spec of imports) {
        expect(spec, `${file} must not import ${spec}`).not.toMatch(
          /^(@synod\/(ui|demo|web|electron)|electron$|node:)|apps\/|packages\/(ui|demo)/,
        );
      }
    }
  });

  it('keeps packages/ui free of demo, web, Electron, and Node dependencies', () => {
    for (const file of collectSourceFiles('packages/ui')) {
      const imports = readImports(file);
      for (const spec of imports) {
        expect(spec, `${file} must not import ${spec}`).not.toMatch(
          /^(@synod\/(demo|web|electron)|electron$|node:)|apps\/|packages\/demo/,
        );
      }
    }
  });

  it('keeps packages/demo free of web, Electron, and Node dependencies', () => {
    for (const file of collectSourceFiles('packages/demo')) {
      const imports = readImports(file);
      for (const spec of imports) {
        expect(spec, `${file} must not import ${spec}`).not.toMatch(
          /^(@synod\/(web|electron)|electron$|node:)|apps\//,
        );
      }
    }
  });

  it('keeps apps/web free of Electron and Node dependencies', () => {
    for (const file of collectSourceFiles('apps/web')) {
      const imports = readImports(file);
      for (const spec of imports) {
        expect(spec, `${file} must not import ${spec}`).not.toMatch(
          /^(@synod\/electron|electron$|node:)|apps\/electron/,
        );
      }
    }
  });

  it('keeps production Electron main/adapters free of demo fixtures', () => {
    for (const file of collectSourceFiles('apps/electron')) {
      const imports = readImports(file);
      for (const spec of imports) {
        expect(spec, `${file} must not import ${spec}`).not.toMatch(
          /^@synod\/demo|packages\/demo/,
        );
      }
    }
  });

  it('produces a pure web bundle without Electron runtime or IPC artifacts when built', () => {
    const bundlePath = path.join(repoRoot, 'dist', 'synod.js');
    if (!existsSync(bundlePath)) return;
    const bundle = readFileSync(bundlePath, 'utf8');
    for (const forbidden of [
      'electronRuntime',
      'ipcRenderer',
      'contextBridge',
      'synod:boss',
      'synod:conversation',
      'node-pty',
      'openProjectFolder',
      'windowMinimize',
      'createTerminal',
      'installedAgents',
      'Open demo',
      'Open simulated demo',
      'orbitDemoFixture',
      'demoRuntime',
    ]) {
      expect(bundle).not.toContain(forbidden);
    }
  });
});
