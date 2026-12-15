import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const releaseBin = path.join(
  repoRoot,
  'engine',
  'target',
  'release',
  process.platform === 'win32' ? 'synod.exe' : 'synod',
);
const debugBin = path.join(
  repoRoot,
  'engine',
  'target',
  'debug',
  process.platform === 'win32' ? 'synod.exe' : 'synod',
);
const binPath = process.env.SYNOD_BIN || (existsSync(releaseBin) ? releaseBin : debugBin);

if (!existsSync(binPath)) {
  console.error(`Missing synod binary (${binPath}). Run: npm run build:embedded`);
  process.exit(1);
}

const tempHome = mkdtempSync(path.join(os.tmpdir(), 'synod-e2e-'));
const providerRequests = [];

const provider = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  providerRequests.push(JSON.parse(body));
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Embedded ' } }] }) + '\n\n');
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'E2E ok.' } }] }) + '\n\n');
  res.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
});

await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
const providerAddr = provider.address();
const providerUrl = `http://127.0.0.1:${providerAddr.port}/v1/chat/completions`;

// Note: synod ui withholds the bootstrap link if stderr is piped, so --no-open in piped mode
// verifies public origin on stdout and HTTP asset/rejection contracts, OR run interactively for full token flow.
// Here we spawn with --no-open and inspect stdout + root HTML + unauthenticated API guard.
const child = spawn(binPath, ['ui', '--no-open'], {
  cwd: repoRoot,
  env: {
    ...process.env,
    LOCALAPPDATA: tempHome,
    XDG_DATA_HOME: tempHome,
    HOME: tempHome,
    SYNOD_CHAT_URL: providerUrl,
    SYNOD_CHAT_STREAM: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

try {
  const origin = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for listener: ${buf}`)), 10_000);
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const match = buf.match(/Synod listening on (http:\/\/127\.0\.0\.1:\d+)\//);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`synod exited early (${code}): ${buf}`));
    });
  });

  const rootRes = await fetch(`${origin}/`);
  assert.equal(rootRes.status, 200);
  const html = await rootRes.text();
  assert.ok(html.includes('<script src="/bootstrap.js"></script>'), 'Embedded HTML must include /bootstrap.js');
  assert.ok(html.includes('./synod.js'), 'Embedded HTML must reference ./synod.js');

  const jsRes = await fetch(`${origin}/synod.js`);
  assert.equal(jsRes.status, 200);
  const jsText = await jsRes.text();
  assert.ok(!jsText.includes('electronRuntime'), 'Web bundle must exclude electronRuntime');

  const unauthHealth = await fetch(`${origin}/api/v1/health`);
  assert.equal(unauthHealth.status, 401);

  console.log(`PASS: synod ui embedded server verified at ${origin} (HTML, bootstrap, pure web JS, 401 auth guard)`);
} finally {
  child.kill('SIGINT');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, 5000);
    child.on('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  provider.closeAllConnections();
  provider.close();
  rmSync(tempHome, { recursive: true, force: true });
}
