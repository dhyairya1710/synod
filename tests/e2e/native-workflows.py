"""Windows embedded browser integration. Requires Git, Python Playwright and Edge.
Set SYNOD_BIN to a trusted embedded build and SYNOD_SCREENSHOTS to a private
output directory. The default uses an ephemeral loopback fixture. Set SYNOD_TEST_MODEL to run
the real-model walkthrough on 127.0.0.1:11434 with a supported local chat model.
"""
import ctypes
import json
import msvcrt
import os
import re
import signal
import subprocess as sp
import sys
import tempfile
import threading
import time
import traceback
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
if len(sys.argv) == 1:
    # A dedicated, non-visible console keeps the one-use link out of logs.
    info = sp.STARTUPINFO()
    info.dwFlags |= sp.STARTF_USESHOWWINDOW
    info.wShowWindow = sp.SW_HIDE
    result = sp.run([sys.executable, __file__, 'private'], timeout=900,
                    creationflags=sp.CREATE_NEW_CONSOLE, startupinfo=info,
                    stdout=sp.PIPE, stderr=sp.PIPE)
    print(result.stdout.decode(errors='replace'))
    sys.exit(result.returncode)

from playwright.sync_api import sync_playwright

binary = Path(os.environ['SYNOD_BIN']).resolve(strict=True)
outdir = Path(os.environ['SYNOD_SCREENSHOTS'])
outdir.mkdir(parents=True, exist_ok=True)
edge = Path(os.environ['ProgramFiles(x86)']) / 'Microsoft/Edge/Application/msedge.exe'
previous, calls, errors, requests = set(), [], [], []
hold = threading.Event()
cancelled = threading.Event()
model = 'fixture/editor'
original = '{\n  "title": "Field notes",\n  "pageSize": 10,\n  "showDates": true\n}\n'
proposed = original.replace('10,', '24,')
task = 'Show 24 entries per page and keep the other settings unchanged.'
reply = 'Select the settings file and review the proposed change before applying it.'
secret = re.compile(r'#bootstrap=|Bearer [A-Za-z0-9]+|fixture-key-only')
stage = 'start'


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        assert self.path == '/v1/models'
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps({'data': [{'id': model}]}).encode())

    def do_POST(self):
        try:
            data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            assert self.headers.get('Authorization') == 'Bearer fixture-key-only'
            assert data['model'] == model and data['stream']
            assert len(data['messages']) == 2 and 'tools' not in data
            prompt = data['messages'][1]['content']
            answer = reply
            if prompt == 'How should I change my page size?':
                job = 'Chat'
            elif 'What steps should the developer take?' in prompt:
                job = 'Plan'
                answer = 'Change the page size to 24 and check the preserved settings.'
            else:
                submitted = json.loads(prompt)
                assert submitted['path'] == 'src/settings.json'
                assert submitted['text'] == original and set(submitted) == {'path', 'text', 'task', 'plan', 'instructions'}
                assert submitted['plan'] == 'Change the page size to 24 and check the preserved settings.'
                job = submitted['task']
                answer = json.dumps({'text': proposed})
                if job == 'Malformed':
                    answer = '{"text":"incomplete'
            if job != 'Plan':
                calls.append(job)
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.end_headers()
            for i, piece in enumerate((answer[:8], answer[8:])):
                delta = json.dumps({'choices': [{'delta': {'content': piece}}]})
                self.wfile.write(('data: ' + delta + '\n\n').encode())
                self.wfile.flush()
                if i == 0 and job in ('Cancel me', 'Interrupt me'):
                    self.connection.settimeout(60)
                    try:
                        assert not self.connection.recv(1)
                    except ConnectionResetError:
                        pass
                    cancelled.set()
                    return
                if i == 0 and job == 'Reconnect':
                    assert hold.wait(65)
                time.sleep(0.22)
            self.wfile.write(b'data: [DONE]\n\n')
            self.wfile.flush()
        except Exception as exc:
            errors.append(type(exc).__name__)


@contextmanager
def server(kill=False):
    output = os.open('CONOUT$', os.O_RDWR | os.O_BINARY)
    console = ctypes.c_void_p(msvcrt.get_osfhandle(output))
    proc = sp.Popen([str(binary), 'ui', '--no-open', '--workspace', str(root)],
                    creationflags=sp.CREATE_NEW_PROCESS_GROUP, cwd=root, env=env,
                    stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=output)
    try:
        public = proc.stdout.readline().decode()
        assert not secret.search(public)
        origin = re.search(r'http://127\.0\.0\.1:\d+/', public).group()
        buf, count = ctypes.create_unicode_buffer(30000), ctypes.c_ulong()
        for _ in range(250):
            assert ctypes.windll.kernel32.ReadConsoleOutputCharacterW(
                console, buf, 29999, 0, ctypes.byref(count))
            tickets = re.findall(r'#bootstrap=([a-f0-9]{64})', buf.value)
            if tickets and tickets[-1] not in previous:
                break
            time.sleep(0.05)
        ticket = tickets[-1]
        assert ticket not in previous
        previous.add(ticket)
        yield origin, origin + '#bootstrap=' + ticket
        if kill:
            proc.kill()
            proc.wait(timeout=15)
        else:
            proc.send_signal(signal.CTRL_BREAK_EVENT)
            assert proc.wait(timeout=15) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait()
        os.close(output)


def button(name):
    return page.get_by_role('button', name=name, exact=True)


def visible(text):
    page.get_by_text(text, exact=True).first.wait_for()


def shot(name):
    page.wait_for_timeout(340)
    assert '#' not in page.url and not secret.search(page.locator('body').inner_text())
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    page.screenshot(path=outdir / (name + '.png'), animations='disabled')
    print('PASS', name, flush=True)


def launch(link):
    page.goto(link, wait_until='load', timeout=85000)
    button('IDE').wait_for()
    assert '#' not in page.url
    assert not page.evaluate('Boolean(window.electronAPI)')
    assert not page.locator('.demo-indicator').count()
    assert not page.get_by_role('button', name=re.compile('demo|simulate', re.I)).count()


def select_file():
    if button('New workflow').is_visible():
        button('New workflow').click()
    button('settings.json').or_(button('src')).first.wait_for()
    if button('src').is_visible():
        button('src').click()
    button('settings.json').wait_for()
    button('settings.json').click()
    page.locator('.project-preview pre').wait_for()


def roles():
    panel = page.locator('.boss-composer')
    panel.locator('.boss-heading [role=status]').filter(has_text=re.compile('^Detected$|^Ready$')).wait_for()
    if panel.get_by_text('Detected', exact=True).is_visible():
        for label in ['Boss', 'Implementer']:
            panel.get_by_label(label, exact=True).select_option(model)
        button('Save roles').click()
    panel.get_by_text('Ready', exact=True).wait_for()
    for label in ['Boss', 'Implementer']:
        assert panel.get_by_label(label, exact=True).input_value() == model


def start(goal):
    roles()
    if live_model:
        button('Include AGENTS.md').click()
        page.locator('.boss-guide pre').wait_for()
        assert page.locator('.boss-guide pre').text_content() == approved_rules
    page.get_by_role('textbox', name='Development task').fill(goal)
    button('Ask Boss AI').click()
    button('Start Implementer').wait_for()
    plan = page.locator('.boss-plan').inner_text()
    assert plan and plan != goal and '24' in plan
    assert content() == original and not button('Approve and apply').count()
    if live_model:
        assert page.locator('.boss-handoff pre').text_content() == approved_rules
        print('Boss plan', repr(plan), 'instructions', repr(approved_rules), flush=True)
        shot('live-plan')
    button('Start Implementer').click()


base_rules = '# Project rules\n\n- Keep changes small.\n'
approved_rules = base_rules + '- The Implementer should always preserve the newline on edits.\n'


def guidance():
    global stage
    for action in ['reject', 'approve']:
        stage = 'AGENTS.md ' + action
        if action == 'approve':
            button('New workflow').click()
        button('AGENTS.md').click()
        page.locator('.project-preview pre').wait_for()
        roles()
        page.get_by_role('textbox', name='Development task').fill(
            'We often lose the final newline on edits. What should the Implementer always preserve?')
        button('Propose rule').click()
        button('Approve and apply').wait_for()
        snapshot = page.evaluate("""async () => {
            const w = window.synodWeb.workflows;
            return w.proposal((await w.list()).runs[0].id);
        }""")
        assert snapshot['before'] == base_rules and snapshot['after'].startswith(base_rules)
        print('Boss AGENTS.md proposal', repr(snapshot['after']), flush=True)
        assert rules.read_bytes() == base_rules.encode()
        shot('live-guidance-' + action)
        if action == 'reject':
            button('Reject changes').click()
            visible('Proposal rejected')
            assert rules.read_bytes() == base_rules.encode()
        else:
            assert snapshot['after'] == approved_rules
            assert os.environ.get('SYNOD_APPROVED_TEST_DIFFS') == '1'
            button('Approve and apply').click()
            button('Verify changes').click()
            visible('File verification passed')
            assert rules.read_bytes() == approved_rules.encode()
            shot('live-guidance-verified')


def inspect_review():
    button('Approve and apply').wait_for()
    button('Unified').click()
    diff = page.locator('.rc-diff-pane').inner_text()
    assert 'pageSize' in diff and '10' in diff and '24' in diff
    assert target.read_bytes() == original.encode()


def content():
    return target.read_bytes().decode()


def agents_run():
    global stage
    for i in range(600):
        (root / f'component-{i:03}.txt').touch()
    stage = 'create project specialists'
    with server() as (_, link):
        launch(link)
        button('IDE').click()
        field = page.get_by_label('Project-relative file path')
        field.fill('src/settings.json')
        field.press('Enter')
        page.locator('.project-preview pre').wait_for()
        roles()
        button('Manage agents').click()
        dialog = page.get_by_role('dialog', name='Project agents')
        for i, name in enumerate(['Architect', 'Test lead']):
            button('Add agent').click()
            card = dialog.locator('article').nth(i)
            card.get_by_label('Name', exact=True).fill(name)
            card.get_by_label('Architecture' if i == 0 else 'Test strategy', exact=True).check()
            if i == 0:
                card.get_by_label('LLM Council', exact=True).check()
                assert not button('Save team').is_enabled()
            else:
                card.locator('input[type=file]').set_input_files({
                    'name': 'SKILL.md', 'mimeType': 'text/markdown',
                    'buffer': b'Check the numeric type and the final newline.',
                })
                page.wait_for_function("document.querySelectorAll('article textarea')[1].value.length > 0")
        shot('agents-configured')
        page.set_viewport_size({'width':360,'height':800})
        shot('agents-narrow')
        page.set_viewport_size({'width':1440,'height':900})
        button('Save team').click()
        dialog.wait_for(state='hidden')
        saved = page.evaluate('window.synodWeb.workflows.roles().then(r => r.saved.agents)')
        assert len(saved) == 2 and saved[1]['guidance'].startswith('Check the numeric')
    stage = 'consult persisted specialists'
    with server() as (_, link):
        launch(link)
        button('IDE').click()
        field = page.get_by_label('Project-relative file path')
        field.fill('src/settings.json')
        field.press('Enter')
        page.locator('.project-preview pre').wait_for()
        roles()
        assert page.evaluate('window.synodWeb.workflows.roles().then(r => r.saved.agents)') == saved
        page.get_by_label('Development task').fill('Change pageSize from 10 to 24. Keep the file as one line with its final newline.')
        button('Ask Boss AI').click()
        button('Start Implementer').or_(page.get_by_text('Execution failed',exact=True)).wait_for()
        run = page.evaluate('window.synodWeb.workflows.list().then(r => r.runs[0])')
        print('Council result',run['status'],run['error'],run['events'],flush=True)
        assert run['status'] == 'planned' and run['plan'].strip()
        assert [(v['name'],v['peer']) for v in run['advice']] == [
            ('Architect',False), ('Test lead',False), ('Architect',True)]
        for opinion in run['advice']:
            print(opinion['name'],opinion['peer'],repr(opinion['text'][:460]),flush=True)
            assert opinion['text'].strip()
        print('Boss synthesis',repr(run['plan'][:520]),flush=True)
        for summary in page.locator('.boss-handoff summary').all():
            summary.click()
        shot('agents-council')
        assert content() == original and not button('Approve and apply').count() and not errors
        print('PASS imported skill, restart, two agents, blind peer review and Boss plan before any delegation')


def live_run():
    """One real local model, no provider fixture and no paid configuration."""
    global stage
    goal = 'Change pageSize from 10 to 24. Keep the file as one line with its final newline.'
    with server() as (_, link):
        stage = 'live chat isolation'
        launch(link)
        setup()
        field = page.get_by_role('textbox', name='Message Synod')
        field.fill('What is 2 + 2? Answer in one short sentence.')
        field.press('Enter')
        page.get_by_text('2 + 2 equals 4.', exact=True).first.wait_for()
        assert content() == original
        assert not [p for m, p in requests if m == 'POST' and ('workflows' in p or 'workspace' in p)]
        shot('live-chat')
        button('IDE').click()
        guidance()
        stage = 'real cancellation'
        select_file()
        start(goal)
        button('Cancel workflow').click()
        visible('Cancelled')
        assert content() == original
        shot('live-cancel')
        for action in ['reject', 'conflict', 'review']:
            stage = 'live ' + action
            select_file()
            start(goal)
            inspect_review()
            assert content() == original
            button('Split').click()
            shot('live-' + action)
            if action == 'reject':
                button('Reject changes').click()
                visible('Proposal rejected')
                assert content() == original
            elif action == 'conflict':
                target.write_bytes(b'newer user edit\n')
                button('Approve and apply').click()
                visible('External edit detected')
                assert content() == 'newer user edit\n'
                shot('live-external-edit')
                target.write_bytes(original.encode())
    stage = 'restore proposal'
    with server() as (_, link):
        launch(link)
        button('IDE').click()
        inspect_review()
        stage = 'live approval'
        assert content() == original
        snapshot = page.evaluate("""async () => {
            const w = window.synodWeb.workflows;
            return w.proposal((await w.list()).runs[0].id);
        }""")
        assert snapshot['before'] == original and snapshot['after'] == proposed
        assert os.environ.get('SYNOD_APPROVED_TEST_DIFFS') == '1'
        button('Approve and apply').click()
        button('Verify changes').wait_for()
        assert content() == proposed
        button('Verify changes').click()
        visible('File verification passed')
        assert 'JSON parsed successfully' in page.locator('.native-progress').inner_text()
        assert json.loads(content()) == {'pageSize': 24}
        shot('live-verified')
        button('New workflow').click()
        visible('Ready')
        roles()
        shot('live-roles-restored')
        print('PASS real model', model, 'isolated chat, cancellation, rejection, stale approval, restart, approval, exact bytes and JSON')
        assert not errors


def setup():
    button('Set up model').first.click()
    entry = page.get_by_label('Model ID', exact=True)
    entry.fill(model)
    button('Save model').click()
    entry.wait_for(state='hidden')

def run():
    global stage
    with server() as (origin, link):
        stage = 'authentication'
        launch(link)
        for path in ['workspace', 'workflows']:
            assert ctx.request.get(origin + 'api/v1/' + path).status == 401
        assert ctx.request.post(origin + 'api/v1/workflows', headers={'Origin': origin[:-1]}).status == 401
        assert ctx.request.post(origin + 'api/v1/workflows', headers={'Origin': 'null'}).status == 403
        capabilities = page.evaluate("window.synodWeb.read('capabilities')")
        for flag in ['workflows', 'workspaceInspection', 'fileModification', 'conversation', 'streaming']:
            assert capabilities[flag] is True
        assert capabilities['terminal'] is False
        assert not calls
        stage = 'ordinary chat'
        setup()
        field = page.get_by_role('textbox', name='Message Synod')
        field.fill('How should I change my page size?')
        field.press('Enter')
        visible(reply)
        assert calls == ['Chat'] and content() == original
        assert not [p for m, p in requests if m == 'POST' and ('workflows' in p or 'workspace' in p)]
        shot('01-chat')
        stage = 'inspect'
        field.fill(task)
        button('Boss AI').click()
        button('src').wait_for()
        assert page.get_by_role('textbox', name='Development task').input_value() == task
        assert calls == ['Chat']
        for path in ['../outside.txt', 'junction/outside.txt', 'src/../outside.txt', '.git/config', 'raw.dat']:
            code = page.evaluate("p => window.synodWeb.workspace.read(p).then(() => 'bad', e => e.code)", path)
            assert code in ('invalid_path', 'permission_denied', 'file_unavailable', 'binary_file')
        select_file()
        assert 'pageSize' in page.locator('.project-preview pre').inner_text()
        shot('02-project')
        stage = 'cancel'
        start('Cancel me')
        page.get_by_text('Implementer · Received 8 bytes from the model', exact=True).wait_for()
        shot('03-execution')
        button('Cancel workflow').click()
        visible('Cancelled')
        assert cancelled.wait(10) and content() == original
        shot('04-cancelled')
        stage = 'offline and resume'
        select_file()
        start('Reconnect')
        visible('Implementer · Received 8 bytes from the model')
        ctx.set_offline(True)
        page.wait_for_timeout(12500)
        hold.set()
        page.wait_for_timeout(1500)
        ctx.set_offline(False)
        if button('Retry connection').is_visible():
            button('Retry connection').click()
        button('IDE').click()
        inspect_review()
        assert calls.count('Reconnect') == 1
        shot('05-unified')
        button('Split').click()
        page.locator('.rc-diff-pane').get_by_role('button', name='Mark reviewed').click()
        visible('1/1 reviewed')
        shot('06-split')
        page.set_viewport_size({'width': 360, 'height': 800})
        shot('07-compact')
        page.set_viewport_size({'width': 1500, 'height': 940})
        stage = 'reject'
        button('Reject changes').click()
        visible('Proposal rejected')
        assert content() == original
        shot('08-rejected')
        stage = 'conflict'
        select_file()
        start('Check for external edits')
        inspect_review()
        target.write_bytes(b'newer user edit\n')
        button('Approve and apply').click()
        visible('External edit detected')
        assert content() == 'newer user edit\n'
        shot('09-conflict')
        target.write_bytes(original.encode())
        stage = 'malformed'
        select_file()
        start('Malformed')
        visible('Execution failed')
        assert content() == original
        shot('10-invalid-response')
        stage = 'review before restart'
        select_file()
        start(task)
        inspect_review()
        assert len(calls) == 6
    stage = 'restart'
    with server() as (_, link):
        launch(link)
        button('IDE').click()
        inspect_review()
        assert len(calls) == 6
        stage = 'approve'
        button('Approve and apply').click()
        button('Verify changes').wait_for()
        assert content() == proposed
        shot('11-applied')
        stage = 'verify'
        button('Verify changes').click()
        visible('File verification passed')
        assert 'JSON parsed successfully' in page.locator('.native-progress').inner_text()
        shot('12-verified')
        button('View saved proposal').click()
        button('Back to outcome').wait_for()
        assert button('Approve and apply').count() == 0
        button('Back to outcome').click()
        button('Chat').click()
        page.locator('.run-row').first.click()
        page.get_by_text(reply, exact=True).first.wait_for()
        assert len(calls) == 6
        stage = 'verify later edit'
        target.write_bytes(original.encode())
        button('IDE').click()
        button('Verify again').click()
        visible('Verification failed')
        assert content() == original
    stage = 'interrupted execution'
    with server(kill=True) as (_, link):
        launch(link)
        button('IDE').click()
        page.locator('select[aria-label="Workflow history"] option').nth(1).wait_for(state='attached')
        button('New workflow').wait_for()
        select_file()
        start('Interrupt me')
        visible('Implementer · Received 8 bytes from the model')
    with server() as (_, link):
        launch(link)
        button('IDE').click()
        visible('Interrupted')
        assert content() == original and len(calls) == 7
        shot('13-recovered')
        assert not secret.search(page.evaluate("JSON.stringify([localStorage,sessionStorage])"))
        assert not errors, 'Provider or page error'
        print('PASS controlled agent, 7 requests including chat, 4 launches, no replay or page errors')


live_model = os.environ.get('SYNOD_TEST_MODEL')
if live_model:
    model = live_model
    original = '{"pageSize":10}\n'
    proposed = '{"pageSize":24}\n'

try:
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        base = Path(tmp)
        root = base / 'Field notes'
        target = root / 'src/settings.json'
        target.parent.mkdir(parents=True)
        target.write_bytes(original.encode())
        rules = root / 'AGENTS.md'
        if live_model:
            rules.write_bytes(base_rules.encode())
        (root / 'raw.dat').write_bytes(b'\0')
        outside = base / 'outside'
        outside.mkdir()
        (outside / 'outside.txt').write_text('private sentinel')
        sp.run(['git', 'init', '-q'], cwd=root, check=True)
        sp.run(['powershell.exe', '-NoProfile', '-Command',
                'New-Item -ItemType Junction -Path junction -Target ../outside | Out-Null'],
               cwd=root, check=True)
        assert (root / 'junction/outside.txt').exists()
        fixture = ThreadingHTTPServer(('127.0.0.1', 0), Provider)
        threading.Thread(target=fixture.serve_forever, daemon=True).start()
        env = {**os.environ, 'LOCALAPPDATA': str(base / 'profile'),
               'SYNOD_CHAT_URL': 'http://127.0.0.1:' + str(fixture.server_port) + '/v1/chat/completions',
               'SYNOD_CHAT_KEY': 'fixture-key-only', 'SYNOD_CHAT_STREAM': '1'}
        if live_model:
            env['SYNOD_CHAT_URL'] = 'http://127.0.0.1:11434/v1/chat/completions'
            env.pop('SYNOD_CHAT_KEY', None)
        browser = pw.chromium.launch(executable_path=str(edge), headless=True, timeout=90000,
                                     args=['--disable-background-networking', '--no-first-run'])
        print('Microsoft Edge', browser.version, flush=True)
        ctx = browser.new_context(viewport={'width': 1500, 'height': 940})
        ctx.set_default_timeout(125000 if live_model else 45000)
        page = ctx.new_page()
        page.on('pageerror', lambda exc: errors.append(type(exc).__name__))
        page.on('request', lambda request: requests.append((request.method, urlsplit(request.url).path)))
        try:
            if live_model:
                if os.environ.get('SYNOD_TEST_TEAM') == '1':
                    agents_run()
                else:
                    live_run()
            else:
                run()
        except Exception:
            if not secret.search(page.locator('body').inner_text()):
                page.screenshot(path=outdir / 'diagnostic.png')
            raise
        finally:
            hold.set()
            browser.close()
            fixture.shutdown()
except Exception as exc:
    print('FAIL', stage, type(exc).__name__,
          [f.lineno for f in traceback.extract_tb(exc.__traceback__) if f.filename == __file__],
          'requests', len(calls), 'errors', errors)
    sys.exit(1)
