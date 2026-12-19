"""Windows + Edge. Exercise a real Git project against a deterministic local model.
SYNOD_LIVE_RUNNER=codex|claude|agy|opencode opts into running an installed CLI on
synthetic files only. Add SYNOD_LIVE_EDIT=1 for an edit restricted to JSON data.
SYNOD_LIVE_MODEL overrides the CLI default. SYNOD_TEST_PICKER=1 opts into
the Windows folder dialog and a paid test prompt for default live runners.
Only the fixed, locally authored test runs during the live-agent check.
"""
import json
import os
from pathlib import Path
import subprocess as sp
import sys
import tempfile
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from private_console import private_console, serve, secret

private_console()
from playwright.sync_api import sync_playwright, expect

binary = Path(os.environ['SYNOD_BIN']).resolve(strict=True)
edge = Path(os.environ['ProgramFiles(x86)']) / 'Microsoft/Edge/Application/msedge.exe'
live = os.environ.get('SYNOD_LIVE_RUNNER')
edit = bool(live) and os.environ.get('SYNOD_LIVE_EDIT') == '1'
goal = 'Set the page size to 24 in settings.json and update the expected value in settings.test.cjs.'
if edit:
    goal = 'In settings.json, replace the literal digits 10 with 24. Use only the number strings as the find and replace fields. Keep the pageSize key and all other bytes unchanged.'
pick = os.environ.get('SYNOD_TEST_PICKER') == '1'
cancelled = threading.Event()
arrived = threading.Event()
calls = []
errors = []


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(b'{"data":[{"id":"example"}]}')

    def do_POST(self):
        try:
            payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            prompt = json.loads(payload['messages'][1]['content'])
            assert payload['model'] == 'example'
            assert 'private sentinel' not in json.dumps(prompt)
            if prompt.get('task') == 'Cancel this task':
                arrived.set()
                cancelled.wait(30)
                return
            calls.append(prompt)
            if 'rankedPaths' in prompt:
                assert 'settings.test.cjs' in prompt['rankedPaths']
                assert 'files' not in prompt and '.env' not in prompt['rankedPaths']
                answer = {'plan': 'Update the page size and the regression test. Run Node tests.',
                          'paths': ['settings.json', 'settings.test.cjs']}
            elif prompt['feedback']:
                answer = [{'path': 'settings.json', 'find': '24', 'replace': '30'},
                          {'path': 'settings.test.cjs', 'find': '24', 'replace': '30'}]
            elif not prompt['lastCheck']:
                # Deliberate first failure. Only the implementation should be retried.
                answer = [{'path': 'settings.json', 'find': '10', 'replace': '24'}]
            else:
                assert 'Exit 1' in prompt['lastCheck'] and '24' in prompt['files']['settings.json']
                answer = [{'path': 'settings.test.cjs', 'find': '10', 'replace': '24'}]
            reply = json.dumps({'choices': [{'delta': {'content': json.dumps(answer)}}]})
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.end_headers()
            self.wfile.write(f'data: {reply}\n\ndata: [DONE]\n\n'.encode())
        except Exception as error:
            errors.append(type(error).__name__)


def exercise(page, tmp):
    root = tmp / 'Reading list'
    root.mkdir()
    env = {**os.environ, 'LOCALAPPDATA': str(tmp / 'profile'),
           'SYNOD_CHAT_URL': f'http://127.0.0.1:{httpd.server_port}/v1/chat/completions',
           'SYNOD_CHAT_STREAM': '1'}
    env.pop('SYNOD_CHAT_KEY', None)

    def git(*args):
        return sp.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                *args], cwd=root).decode().strip()

    git('init', '-q')
    (root / 'settings.json').write_text('{"pageSize":10}\n')
    (root / 'settings.test.cjs').write_text(
        "require('node:test')('page size', () => require('node:assert').equal(require('./settings.json').pageSize, "
        + ('24' if edit else '10') + "));\n")
    (root / '.env').write_text('private sentinel')
    git('add', '--force', 'settings.json', 'settings.test.cjs', '.env')
    git('commit', '-q', '-m', 'Test project')
    base = git('rev-parse', 'HEAD')
    (root / 'notes.md').write_text('staged')
    git('add', 'notes.md')
    (root / 'notes.md').write_text('user work')
    dirty = git('status', '--porcelain')
    index = (root / '.git/index').read_bytes()

    def button(name):
        return page.get_by_role('button', name=name, exact=True).first

    def shot(name):
        page.wait_for_timeout(300)
        assert not secret.search(page.locator('body').inner_text())
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
        if os.environ.get('SYNOD_SCREENSHOTS'):
            out = Path(os.environ['SYNOD_SCREENSHOTS'])
            out.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=out / (name + '.png'), animations='disabled')

    def status(text):
        if live:
            page.wait_for_function("""expected => {
                const status = document.querySelector('.task-thread h2[role=status]')?.textContent;
                return [expected,'Task failed','Needs attention','Interrupted'].includes(status);
            }""", arg=text, timeout=210000)
            if page.locator('.task-thread h2[role=status]').inner_text() != text:
                print('Runner failure', live, page.evaluate("""async () => {
                    const tasks = window.synodWeb.workspace.tasks;
                    const t = (await tasks({action:'get',id:(await tasks()).history[0].id})).task;
                    return {status:t.status,code:t.error,calls:t.calls};
                }"""), flush=True)
        expect(page.locator('.task-thread h2[role=status]')).to_have_text(text, timeout=5000 if live else 65000)

    def current():
        return page.evaluate("""async () => {
            const tasks = window.synodWeb.workspace.tasks;
            return (await tasks({action:'get',id:(await tasks()).history[0].id})).task;
        }""")

    server = []
    with serve(binary, root, env, grant=not pick, on_launch=server.append, kill=not live) as (_, link):
        page.goto(link)
        button('Open project' if pick else 'New task').wait_for()
        shot('01-chat')
        if pick:
            from windows_picker import choose_project
            assert not page.evaluate("window.synodWeb.read('capabilities').then(c=>c.workspaceInspection)")
            if live and not os.environ.get('SYNOD_LIVE_MODEL'):
                page.locator('.web-model-status').click()
                button('Coding agents').click()
                name = {'codex':'Codex','claude':'Claude Code','agy':'Antigravity','opencode':'OpenCode'}[live]
                row = page.locator('.agent-line').filter(has_text=name).first
                row.get_by_role('button').click()
                expect(row.get_by_role('status')).to_have_text('Ready', timeout=120000)
                shot('01-verified')
                page.keyboard.press('Escape')
            button('Open project').click()
            choose_project(page,server[0],root)
            print('PASS native folder authorization, task composer without restart',flush=True)
        button('New task').click()
        if pick and live and not os.environ.get('SYNOD_LIVE_MODEL'):
            expect(page.locator('select[aria-label="Coding agent"] option[value="'+live+'"]')).to_contain_text('Ready')
        page.get_by_label('Coding agent', exact=True).select_option(live or 'local')
        if edit:
            page.get_by_label('Autonomy', exact=True).select_option('custom')
            if os.environ.get('SYNOD_LIVE_MODEL'):
                page.get_by_label('Primary agent model', exact=True).fill(os.environ['SYNOD_LIVE_MODEL'])
            page.get_by_placeholder('One relative path per line, up to eight').fill('settings.json')
            page.get_by_label('Restrict discovery and edits to pinned paths').check()
            button('Save settings').click()
        if not live:
            button('Task settings').click()
            page.get_by_label('Primary agent model', exact=True).fill('example')
            button('Save settings').click()
        if not live:
            page.get_by_role('textbox', name='Project task', exact=True).fill('Cancel this task')
            button('Create plan').click()
            assert arrived.wait(20)
            button('Stop task').click()
            status('Cancelled')
            cancelled.set()
            assert git('rev-parse', 'HEAD') == base and git('status', '--porcelain') == dirty
            shot('02-cancelled')
            button('New task').click()
            print('PASS cancelled running project task without checkout changes',flush=True)
        page.get_by_role('textbox', name='Project task', exact=True).fill(goal)
        shot('02-task')
        button('Create plan').click()
        status('Plan ready')
        shot('03-plan')
        if edit:
            def task():
                return page.evaluate("""async () => {
                    const tasks = window.synodWeb.workspace.tasks;
                    return (await tasks({action:'get',id:(await tasks()).history[0].id})).task;
                }""")
            assert task()['paths'] == ['settings.json']
            button('Approve plan and run').click()
            status('Ready for your review')
            result = task()
            assert result['exit'] == 0 and result['paths'] == ['settings.json']
            button('Changes').click()
            shot('04-live-review')
            button('Create local branch').click()
            status('Branch created')
            branch = git('branch', '--list', 'synod/*')
            assert git('diff', '--name-only', base, branch) == 'settings.json'
            assert json.loads(git('show', f'{branch}:settings.json')) == {'pageSize':24}
            assert git('rev-parse', 'HEAD') == base and (root / '.git/index').read_bytes() == index
            assert git('status', '--porcelain') == dirty and not errors
            print('PASS live plan, scoped edit, Node test and local branch', live,
                  {k:result[k] for k in ['calls', 'estimated', 'reported_input', 'reported_output', 'cached']})
            return
        if live:
            assert 'settings.json' in page.locator('.task-paths').inner_text()
            button('Reject plan').click()
            status('Rejected')
            print('PASS live CLI planning and rejection', live)
            return
        assert len(calls) == 1
        button('Approve plan and run').click()
        status('Ready for your review')
        assert len(calls) == 3
        button('Changes').click()
        expect(page.locator('.task-detail')).to_contain_text('settings.test.cjs')
        shot('04-review')
        page.set_viewport_size({'width': 390, 'height': 844})
        shot('05-narrow-review')
        page.keyboard.press('Escape')
        page.set_viewport_size({'width': 1440, 'height': 900})
        first = current()
        assert first['status'] == 'review' and [c['exit'] for c in first['checks']] == [1, 0]
        page.get_by_label('Revision instructions').fill('Use 30 instead, including the test.')
        button('Request revision and rerun checks').click()
        # The old review and draft text can both be visible before the POST completes.
        # Wait for the journaled replacement and the check on its exact tree.
        page.wait_for_function("""async first => {
            const t = (await window.synodWeb.workspace.tasks({action:'get', id:first.id})).task;
            return t.version > first.version && t.status === 'review' && t.tree !== first.tree
                && t.checks.at(-1)?.tree === t.tree && t.exit === 0;
        }""", arg={k:first[k] for k in ('id','version','tree')}, timeout=65000)
        status('Ready for your review')
        assert len(calls) == 4
        button('Activity').click()
        expect(page.locator('.task-detail')).to_contain_text('Exit 0')
        shot('06-activity')
        reviewed = current()
        assert reviewed['calls'] == 4 and reviewed['base'] == base
        assert (root / '.git/index').read_bytes() == index
        assert git('status', '--porcelain') == dirty
        print('Interrupt at completed review', reviewed['tree'], flush=True)
        assert not git('branch', '--list', 'synod/*')
    with serve(binary, root, env) as (_, link):
        page.goto(link)
        page.locator('.task-row').first.wait_for()
        page.keyboard.press('Alt+Shift+k')
        page.get_by_label('Search commands').fill('Review Centre')
        page.keyboard.press('Enter')
        page.locator('.review-queue .run-row').first.click()
        status('Ready for your review')
        expect(page.locator('.task-detail')).to_contain_text('settings.test.cjs')
        assert current() == reviewed and len(calls) == 4
        assert (root / '.git/index').read_bytes() == index
        for version, tree in [(first['version'], reviewed['tree']), (reviewed['version'], first['tree'])]:
            rejected = page.evaluate("""async op => {
                try { await window.synodWeb.workspace.tasks(op); }
                catch (error) { return error.code; }
            }""", dict(action='publish', id=reviewed['id'], version=version, tree=tree))
            assert rejected == 'stale_revision' and current() == reviewed
            assert not git('branch', '--list', 'synod/*')
        button('Create local branch').click()
        status('Branch created')
        branch = git('branch', '--list', 'synod/*')
        assert branch.startswith('synod/')
        assert json.loads(git('show', f'{branch}:settings.json'))['pageSize'] == 30
        assert git('rev-parse', 'HEAD') == base
        assert git('rev-parse', f'{branch}^') == base
        assert git('rev-parse', branch+'^{tree}') == reviewed['tree']
        print('PASS exact reviewed tree and parent after forced exit, stale approvals rejected', branch)
        assert (root / '.git/index').read_bytes() == index
        assert git('status', '--porcelain') == dirty
        assert (root / 'notes.md').read_text() == 'user work'
        assert len(calls) == 4 and not errors
        shot('07-branch')
    print('PASS guided plan, two files, failed check, repair, revision, restart, approval, untouched checkout')


httpd = ThreadingHTTPServer(('127.0.0.1', 0), Fixture)
threading.Thread(target=httpd.serve_forever, daemon=True).start()
with tempfile.TemporaryDirectory() as folder, sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=str(edge), headless=True, timeout=90000)
    page = browser.new_page(viewport={'width':1440, 'height':900})
    page.set_default_timeout(20000)
    page.on('pageerror', lambda exc: errors.append(type(exc).__name__))
    try:
        exercise(page, Path(folder))
    except Exception as exc:
        if os.environ.get('SYNOD_SCREENSHOTS') and not secret.search(page.locator('body').inner_text()):
            page.screenshot(path=Path(os.environ['SYNOD_SCREENSHOTS']) / 'diagnostic.png')
        print('FAIL', type(exc).__name__, [f.lineno for f in traceback.extract_tb(exc.__traceback__)
              if f.filename == __file__], 'calls', len(calls), 'errors', errors)
        sys.exit(1)
    finally:
        browser.close()
        httpd.shutdown()
