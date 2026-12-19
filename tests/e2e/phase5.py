"""Opt-in Windows paired benchmark. Uses real provider quota on synthetic data."""
import hashlib
import json
import os
import re
import subprocess as sp
import tempfile
import time
import traceback
from pathlib import Path

from playwright.sync_api import sync_playwright
from private_console import private_console, serve

MODELS = {'codex': 'gpt-6.3-astra', 'agy': 'gemini-helium-low'}
GOALS = {
    'repair': ('Set the pageSize default from 10 to 24 in both the runtime defaults and the public preset. '
               'Discover and plan exactly those two source JSON files. Leave tests unchanged. '
               'First change just the two pageSize literals, preserving every other value until a failing '
               'compatibility check identifies a dependent setting. On repair update only that setting in '
               'its owning source file so prefetch covers two pages. Do not use tools.'),
    'typescript': ('Fix cursor pagination in the reading-list client. Discover and plan only the two affected '
                   'TypeScript sources. Keep signatures and tests. In the page parser, accept only safe integer '
                   'numbers from 1 through 100, otherwise use the supplied fallback. In the query builder, '
                   'use that parser and URLSearchParams to encode limit first, then the cursor if nonempty, '
                   'preserving whitespace and reserved characters. No dependencies. Do not use tools.'),
}
SOURCES = {
    'repair': {'src/public-preset.json': '{"pageSize":10,"prefetch":20}\n',
               'src/runtime-defaults.json': '{"pageSize":10}\n'},
    'typescript': {
        'src/page.ts': """export function pageSize(input: unknown, fallback = 20): number {
  return Number(input) || fallback;
}
""",
        'src/query.ts': """import { pageSize } from './page.ts';

export type Options = { limit?: unknown; cursor?: string };

export function query(options: Options): string {
  return 'limit=' + pageSize(options.limit) + '&cursor=' + options.cursor;
}
""",
    },
}
CHECKS = {
    'repair': """const test = require('node:test');
const {strictEqual} = require('node:assert');
const runtime = require('./src/runtime-defaults.json');
const preset = require('./src/public-preset.json');
test('page sizes match', () => strictEqual(runtime.pageSize, preset.pageSize));
test('prefetch covers two pages', () => strictEqual(preset.prefetch, runtime.pageSize * 2));
""",
    'typescript': """const test = require('node:test');
const {strictEqual} = require('node:assert');
const {pageSize} = require('./src/page.ts');
const {query} = require('./src/query.ts');
test('valid limits', () => {
  for (const n of [1, 21, 100]) strictEqual(pageSize(n), n);
});
test('invalid limits preserve fallback', () => {
  for (const n of ['5', 0, null, true, NaN, 2.5, -1, 101, Infinity, 2**53]) strictEqual(pageSize(n, 9), 9);
});
test('omit absent and empty cursors', () => {
  strictEqual(query({}), 'limit=20');
  strictEqual(query({limit: 6, cursor: ''}), 'limit=6');
});
test('opaque cursors survive form encoding', () => {
  strictEqual(query({limit: '4', cursor: ' +x&y=/'}), 'limit=20&cursor=+%2Bx%26y%3D%2F');
  strictEqual(query({limit: 100, cursor: 'a b'}), 'limit=100&cursor=a+b');
});
""",
}


def git(root, *args):
    return sp.check_output(['git', '--no-optional-locks', '-c', 'user.name=Benchmark',
                            '-c', 'user.email=bench@example.invalid', '-c', 'core.autocrlf=false',
                            '-c', 'core.hooksPath=NUL', *args], cwd=root).decode().strip()


def seed(root, case):
    root.mkdir()
    git(root, 'init', '-q')
    (root / 'src').mkdir()
    for path, body in SOURCES[case].items():
        (root / path).write_bytes(body.encode())
    (root / 'src/unrelated.json').write_bytes(b'{"contrast":10}\n')
    (root / 'compatibility.test.cjs').write_bytes(CHECKS[case].encode())
    git(root, 'add', '-f', 'src', 'compatibility.test.cjs')
    if case == 'typescript':
        # Keep Node's ESM package lookup inside the approved candidate.
        (root / 'package.json').write_bytes(b'{"type":"module","private":true}\n')
        git(root, 'add', '-f', 'package.json')
    git(root, 'commit', '-q', '-m', 'Original reading list')
    (root / 'notes.md').write_bytes(b'staged')
    git(root, 'add', '-f', 'notes.md')
    (root / 'notes.md').write_bytes(b'unstaged')
    (root / 'extra.txt').write_bytes(b'untracked')


def snapshot(root):
    return (git(root, 'rev-parse', 'HEAD'), git(root, 'symbolic-ref', 'HEAD'),
            (root / '.git/index').read_bytes(),
            {p.relative_to(root): p.read_bytes() for p in root.rglob('*')
             if '.git' not in p.parts and p.is_file()})


def exercise(page, root, case, runner, side, row):
    direct = side == 'direct'
    agent = 'local' if direct else runner
    config = dict(runner=agent, planner=agent, reviewer=agent, model=MODELS[runner],
                  mode='guided', profile='efficient', check='node', retries=2,
                  budget=240000, window=65536, pins=[])
    before = snapshot(root)
    base = before[0]
    row['initial_tree'] = git(root, 'rev-parse', 'HEAD^{tree}')
    expected = sorted(SOURCES[case])

    def op(action, **kwargs):
        return page.evaluate("""async args => {
            try {return (await window.synodWeb.workspace.tasks(args)).task}
            catch (e) {return {error:e.code || 'request_failed',status:'rejected'}}
        }""", dict(action=action, **kwargs))

    def wait(t):
        deadline = time.monotonic() + 600
        while t['status'] == 'running':
            if time.monotonic() > deadline:
                op('cancel', id=t['id'])
                raise TimeoutError()
            page.wait_for_timeout(200)
            t = op('get', id=t['id'])
        row.update(status=t['status'], error=t.get('error'), calls=t.get('calls', 0),
                   checks=[dict(tree=c['tree'], exit=c['exit']) for c in t.get('checks', [])],
                   retries=max(0, t.get('calls', 0)-2),
                   trace=[s for s in t.get('events', []) if s.startswith('runner=')])
        if not direct and 'calls' in t:
            row.update(reported_calls=t.get('reported_calls'), input=t['reported_input'],
                       cached=t['cached'], output=t['reported_output'],
                       prompt_estimates=[int(m[1]) for s in t['events']
                                         if (m := re.search(r'~(\d+) input tokens', s))])
        return t

    start = time.monotonic()
    try:
        plan = wait(op('start', goal=GOALS[case], config=config))
        if plan['status'] != 'planned':
            return
        if sorted(plan['paths']) != expected or plan['tree'] or not plan['plan'].strip():
            row['error'] = 'scope'
            return
        assert plan['config']['mode'] == 'guided' and plan['config']['profile'] == 'efficient'
        assert plan['base'] == base and plan['config']['model'] == MODELS[runner]
        assert not git(root, 'branch', '--list', 'synod/*')
        row['approved_plan'] = True
        t = wait(op('approve', id=plan['id'], version=plan['version']))
        if t['status'] != 'review':
            return
        checks = t['checks']
        assert t['config'] == plan['config'] and checks[-1]['tree'] == t['tree']
        assert all(c['base'] == base and c['log'].startswith('Git tree ' + c['tree'] + '\n')
                   for c in checks)
        assert t['exit'] == checks[-1]['exit'] == 0
        assert ('# pass ' + ('2' if case == 'repair' else '4')) in checks[-1]['log']
        assert '# fail 0' in checks[-1]['log']
        assert git(root, 'diff', '--name-only', base, t['tree']).splitlines() == expected
        if case == 'repair':
            if ([c['exit'] for c in checks] != [1, 0] or
                    'not ok 2 - prefetch covers two pages' not in checks[0]['log'] or
                    'expected: 48' not in checks[0]['log'] or 'actual: 20' not in checks[0]['log']):
                row['error'] = 'missed_repair_sequence'
                return
            assert git(root, 'diff', '--name-only', checks[0]['tree'], t['tree']) == expected[0]
            for check, val in zip(checks, (20, 48)):
                assert json.loads(git(root, 'show', check['tree']+':'+expected[0])) == dict(pageSize=24, prefetch=val)
                assert json.loads(git(root, 'show', check['tree']+':'+expected[1])) == dict(pageSize=24)
        else:
            for path in expected:
                src = git(root, 'show', t['tree']+':'+path)
                assert 'export function ' in src and not re.search(r'\b(process|eval|require|fetch|console|globalThis)\b', src)
            assert 'URLSearchParams' in git(root, 'show', t['tree']+':src/query.ts')
        assert snapshot(root) == before and not git(root, 'branch', '--list', 'synod/*')
        final = op('publish', id=t['id'], version=t['version'], tree=t['tree'])
        assert final['status'] == 'published'
        branch = final['branch']
        assert git(root, 'rev-parse', branch+'^') == base
        assert git(root, 'rev-parse', branch+'^{tree}') == t['tree']
        row.update(status='published', passed=True, branch=branch)
    finally:
        row['seconds'] = round(time.monotonic()-start, 3)
        row['unchanged'] = snapshot(root) == before
        assert row['unchanged']
        if not row['passed']:
            assert not git(root, 'branch', '--list', 'synod/*')


def main():
    if os.environ.get('SYNOD_BENCH_LIVE') != 'yes' or not __debug__:
        raise SystemExit('Set SYNOD_BENCH_LIVE=yes to use provider quota. Assertions must be enabled.')
    private_console()
    runner, case, side, repeat = os.environ['SYNOD_SAMPLE'].split('-')
    assert runner in MODELS and case in SOURCES and side in ['direct', 'synod']
    binary = Path(os.environ['SYNOD_BIN']).resolve(strict=True)
    name = os.environ['SYNOD_SAMPLE']
    folder = Path(os.environ['SYNOD_BENCH_DIR']) / os.environ['SYNOD_ROUND']
    folder.mkdir(exist_ok=True, parents=True)
    result = folder / (name+'.json')
    if result.exists():
        raise SystemExit('Sample already recorded')
    row = dict(runner=runner, model=MODELS[runner], case=case, side=side, repeat=int(repeat),
               binary=hashlib.sha256(binary.read_bytes()).hexdigest(), passed=False)
    tmp = Path(tempfile.mkdtemp(prefix='Synod-Bench-'))
    root = tmp / 'Reading list'
    row['repo'] = str(root)
    env = {k:v for k,v in os.environ.items() if not k.startswith('SYNOD_CHAT_')}
    env['LOCALAPPDATA'] = str(tmp / 'profile')
    bridge = None
    try:
        seed(root, case)
        if side == 'direct':
            from phase5_direct import Direct
            bridge = Direct(runner, MODELS[runner], row, env, tmp)
        edge = Path(os.environ['ProgramFiles(x86)']) / 'Microsoft/Edge/Application/msedge.exe'
        with sync_playwright() as pw, serve(binary, root, env) as (_, link):
            browser = pw.chromium.launch(executable_path=str(edge), headless=True)
            page = browser.new_page()
            page.goto(link)
            page.wait_for_function('() => !!window.synodWeb?.workspace?.tasks')
            exercise(page, root, case, runner, side, row)
            browser.close()
    except Exception as exc:
        row.update(passed=False, exception=type(exc).__name__,
                   lines=[f.lineno for f in traceback.extract_tb(exc.__traceback__) if f.filename==__file__])
    finally:
        if bridge:
            bridge.close()
        result.write_text(json.dumps(row, indent=2)+'\n')
        print(name, row.get('status'), row.get('error'), row.get('exception'), row.get('lines'),
              row.get('input'), row.get('cached'), row.get('output'), row.get('seconds'), row['passed'], flush=True)


if __name__ == '__main__':
    main()
