"""Real local model walkthrough for Windows. Requires Edge & Python Playwright.
Set SYNOD_BIN to the extracted executable or the installed synod.cmd shim.
Set SYNOD_TEST_MODEL to an installed loopback model and SYNOD_SCREENSHOTS to
an evidence directory. By default uses a local model. SYNOD_TEST_CODEX=1
opts into hosted Codex requests using the CLI login and synthetic inputs.
"""
import ctypes
import json
import msvcrt
import os
from pathlib import Path
import re
import socket
import subprocess as sp
import sys
import tempfile
import time
import traceback
from contextlib import contextmanager
from urllib.parse import urlparse

if len(sys.argv) == 1:
    # Only signal the console created for this particular walkthrough.
    startup = sp.STARTUPINFO()
    startup.dwFlags |= sp.STARTF_USESHOWWINDOW
    startup.wShowWindow = sp.SW_HIDE
    result = sp.run([sys.executable, __file__, 'console'], startupinfo=startup,
                    creationflags=sp.CREATE_NEW_CONSOLE, timeout=600,
                    stdout=sp.PIPE, stderr=sp.PIPE)
    print(result.stdout.decode(errors='replace'))
    sys.exit(result.returncode)

from playwright.sync_api import sync_playwright

kernel = ctypes.windll.kernel32
binary = Path(os.environ['SYNOD_BIN']).resolve(strict=True)
model = os.environ['SYNOD_TEST_MODEL']
hosted = os.environ.get('SYNOD_TEST_CODEX') == '1'
out = Path(os.environ['SYNOD_SCREENSHOTS'])
out.mkdir(parents=True, exist_ok=True)
seen = set()
stage = 'start'
prompt = 'What is 2 + 2? Answer in one short sentence.'
edge = Path(os.environ['ProgramFiles(x86)']) / 'Microsoft/Edge/Application/msedge.exe'


@contextmanager
def server(profile, project=None):
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith('SYNOD_')}
    env['LOCALAPPDATA'] = str(profile)
    # Use the host default, 127.0.0.1:11434, without any credentials.
    if binary.suffix.lower() == '.cmd':
        env['PATH'] = str(binary.parent) + os.pathsep + env['PATH']
        cmd = ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
               'synod.cmd ui --no-open; exit $LASTEXITCODE']
    else:
        cmd = [str(binary), 'ui', '--no-open']
    if project:
        cmd += ['--workspace', str(project)]
    output = os.open('CONOUT$', os.O_RDWR | os.O_BINARY)
    handle = ctypes.c_void_p(msvcrt.get_osfhandle(output))
    proc = sp.Popen(cmd, cwd=Path.home(), env=env, stdin=sp.PIPE,
                    stdout=sp.PIPE, stderr=output)
    try:
        public = proc.stdout.readline().decode(errors='replace')
        assert '#bootstrap' not in public
        origin = re.search(r'http://127\.0\.0\.1:\d+/', public).group()
        buf, n = ctypes.create_unicode_buffer(30000), ctypes.c_ulong()
        for _ in range(350):
            assert kernel.ReadConsoleOutputCharacterW(handle, buf, 29999, 0, ctypes.byref(n))
            tickets = re.findall(r'#bootstrap=([a-f0-9]{64})', buf.value)
            if tickets and tickets[-1] not in seen:
                break
            time.sleep(0.05)
        ticket = tickets[-1]
        assert ticket not in seen
        seen.add(ticket)
        yield origin + '#bootstrap=' + ticket
    finally:
        if proc.poll() is None:
            # Ignore the broadcast only in this parent, after spawning the child.
            assert kernel.SetConsoleCtrlHandler(None, True)
            try:
                assert kernel.GenerateConsoleCtrlEvent(0, 0)
                try:
                    proc.communicate(b'Y\r\n', timeout=25)
                except sp.TimeoutExpired:
                    proc.kill()
                    raise
            finally:
                kernel.SetConsoleCtrlHandler(None, False)
        os.close(output)
    with socket.socket() as sock:
        sock.settimeout(3)
        assert sock.connect_ex(('127.0.0.1', urlparse(origin).port)) != 0
    print('Ctrl+C closed listener, wrapper exit', proc.returncode, flush=True)
    if binary.suffix.lower() != '.cmd':
        assert proc.returncode == 0


@contextmanager
def fresh_browser():
    # Close both Edge and Playwright before broadcasting Ctrl+C to the
    # dedicated test console. A restart must use a new browser profile.
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=str(edge), headless=True, timeout=90000,
                                     args=['--disable-background-networking', '--no-first-run'])
        print('Microsoft Edge', browser.version)
        try:
            yield browser
        except Exception:
            for ctx in browser.contexts:
                for pg in ctx.pages:
                    if '#' not in pg.url:
                        pg.screenshot(path=out / 'diagnostic.png', timeout=5000)
            raise
        finally:
            browser.close()


def walk(profile):
    global stage
    errors = []
    for first in [True, False]:
        stage = 'first run' if first else 'restart'
        with server(profile) as link, fresh_browser() as browser:
            context = browser.new_context(viewport={'width': 1440, 'height': 900})
            page = context.new_page()
            page.set_default_timeout(90000)
            page.on('pageerror', lambda error: errors.append(type(error).__name__))

            def button(name):
                return page.get_by_role('button', name=name, exact=True)

            def check(name):
                text = page.locator('body').inner_text()
                assert not re.search(r'\bdemo\b|#bootstrap|Bearer ', text, re.I)
                assert '#' not in page.url
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                page.screenshot(path=out / (name + '.png'), animations='disabled')
                assert not errors
                print('PASS', name, flush=True)

            page.goto(link)
            field = page.get_by_role('textbox', name='Message Synod')
            if first:
                stage = 'empty setup'
                setup = button('Set up model').first
                setup.wait_for()
                assert 'Connect a chat model' in page.locator('body').inner_text()
                assert 'SYNOD_CHAT_URL' not in page.locator('body').inner_text()
                assert not button('Files').count()
                check('01-first-run')
                stage = 'keyboard and focus'
                setup.focus()
                page.keyboard.press('Enter')
                entry = page.get_by_label('Model ID', exact=True)
                entry.wait_for()
                assert entry.evaluate('(el) => el === document.activeElement')
                page.keyboard.press('Escape')
                entry.wait_for(state='hidden')
                assert setup.evaluate('(el) => el === document.activeElement')
                page.keyboard.press('Alt+Shift+k')
                page.get_by_role('dialog').first.wait_for()
                check('02-commands')
                page.keyboard.press('Escape')
                page.get_by_role('dialog').first.wait_for(state='hidden')
                stage = 'narrow setup'
                page.set_viewport_size({'width': 360, 'height': 800})
                setup.click()
                page.locator('#offered-models').wait_for()
                assert model in page.locator('#offered-models option').all_text_contents()
                entry.fill('absent-test-id')
                button('Test connection').click()
                page.get_by_text('The provider does not list', exact=False).first.wait_for()
                check('03-missing')
                page.locator('#offered-models').select_option(model)
                button('Test connection').click()
                page.get_by_text('Connection check passed', exact=False).first.wait_for()
                check('04-checked')
                entry.press('Enter')
                entry.wait_for(state='hidden')
                page.set_viewport_size({'width': 1440, 'height': 900})
                stage = 'streaming'
                field.fill(prompt)
                with page.expect_response(lambda r: r.url.endswith('/messages') and
                                          r.request.method == 'POST') as reply:
                    field.press('Enter')
                assert reply.value.status == 200
                assert 'text/event-stream' in reply.value.headers['content-type']
                events = [json.loads(line[6:]) for line in reply.value.body().splitlines()
                          if line.startswith(b'data: ')]
                chunks = [e for e in events if e['type'] == 'delta']
                assert len(chunks) > 1
                text = events[-1]['message']['content']
                assert events[-1]['message']['status'] == 'complete' and '4' in text
                page.get_by_text(text, exact=True).first.wait_for()
                print('PASS real local model', model, len(chunks), 'deltas', repr(text[:150]))
                check('05-reply')
            else:
                page.locator('.run-row').first.click()
                page.get_by_text(text, exact=True).first.wait_for()
                assert prompt in page.locator('body').inner_text()
                check('06-reopened')
                page.get_by_role('button', name=re.compile('Chat model')).first.click()
                assert page.get_by_label('Model ID', exact=True).input_value() == model
            context.close()
    assert not errors


def codex_walk(profile):
    global stage
    root = profile.parent / 'Synod test project'
    root.mkdir()
    sp.run(['git', 'init', '-q', root], check=True)
    target = root / 'settings.json'
    original = b'{"pageSize":10}\n'
    target.write_bytes(original)
    for step in ('chat', 'project', 'restore'):
        stage = step
        with server(profile, root if step != 'chat' else None) as link, fresh_browser() as browser:
            page = browser.new_page(viewport={'width': 1440, 'height': 900})
            page.set_default_timeout(130000)
            def button(name):
                return page.get_by_role('button', name=name, exact=True)
            def shot(name):
                assert '#' not in page.url
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                page.screenshot(path=out / (name + '.png'))
                print('PASS', name, flush=True)
            page.goto(link)
            if step == 'chat':
                button('Set up model').first.click()
                page.get_by_role('button', name=re.compile('OpenAI Codex')).click()
                option = page.locator('#codex-model')
                page.get_by_text('Signed in', exact=False).first.wait_for(timeout=30000)
                ids = option.locator('option').all_text_contents()[1:]
                assert ids and model in ids
                print('Codex catalog', len(ids), 'models', flush=True)
                key = '@codex/' + model
                option.select_option(key)
                shot('01-codex')
                page.set_viewport_size({'width': 360, 'height': 800})
                shot('02-narrow')
                button('Save model').click()
                page.set_viewport_size({'width': 1440, 'height': 900})
                field = page.get_by_role('textbox', name='Message Synod')
                field.fill('What is 11 plus 12? Answer in one simple sentence.')
                with page.expect_response(lambda r: r.url.endswith('/messages') and r.request.method=='POST') as response:
                    field.press('Enter')
                events = [json.loads(line[6:]) for line in response.value.body().splitlines() if line.startswith(b'data: ')]
                print('Codex deltas', sum(e['type']=='delta' for e in events), events[-1]['type'], flush=True)
                assert events[-1]['message']['status']=='complete'
                answer = events[-1]['message']['content']
                assert '23' in answer
                page.get_by_text(answer, exact=True).first.wait_for()
                shot('03-answer')
            else:
                page.get_by_role('button', name=re.compile('Chat model')).first.click()
                page.get_by_text('Signed in', exact=False).first.wait_for(timeout=30000)
                assert page.locator('#codex-model').input_value()==key
                page.keyboard.press('Escape')
                button('Files').click()
                button('settings.json').click()
                page.locator('.project-preview pre').wait_for()
                provider = page.get_by_label('Team provider', exact=True)
                if step=='project':
                    provider.select_option('codex')
                    for label in ('Boss','Implementer'):
                        page.get_by_label(label,exact=True).select_option(key,timeout=30000)
                    button('Save roles').click()
                page.locator('.boss-heading [role=status]').filter(has_text='Ready').wait_for(timeout=30000)
                assert provider.input_value()=='codex'
                assert page.get_by_label('Boss',exact=True).input_value()==key
                shot('04-roles-' + step)
                if step=='restore':
                    continue
                stage='plan'
                page.get_by_label('Development task').fill('Change pageSize from 10 to 24. Preserve the one line and final newline.')
                button('Ask Boss AI').click()
                button('Start Implementer').or_(page.get_by_text('Execution failed',exact=True)).wait_for()
                assert '24' in page.locator('.boss-plan').inner_text(timeout=5000) and target.read_bytes()==original
                shot('05-plan')
                stage='proposal'
                button('Start Implementer').click()
                button('Approve and apply').or_(page.get_by_text('Execution failed',exact=True)).wait_for()
                diff=page.locator('.rc-diff-pane').inner_text(timeout=5000)
                assert '24' in diff and '10' in diff and target.read_bytes()==original
                shot('06-review')
                button('Reject changes').click()
                page.get_by_text('Proposal rejected',exact=True).first.wait_for()
                assert target.read_bytes()==original
                print('PASS hosted rejection left original intact',flush=True)


try:
    with tempfile.TemporaryDirectory(prefix='Synod preview ') as temp:
        (codex_walk if hosted else walk)(Path(temp) / 'clean profile')
except Exception as exc:
    print('FAIL', stage, type(exc).__name__,
          [f.lineno for f in traceback.extract_tb(exc.__traceback__) if f.filename == __file__])
    sys.exit(1)
