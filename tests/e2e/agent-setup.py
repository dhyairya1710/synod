"""Windows Edge integration. Requires SYNOD_BIN, SYNOD_TEST_MODEL on localhost:11434,
and a signed-in Codex installation. Sends fixed test prompts to Codex and the local model.
Uses temporary profiles and a disposable Git project.
"""
import os
from pathlib import Path
import subprocess as sp
import tempfile
import traceback
from private_console import private_console, serve, secret

private_console()
from playwright.sync_api import sync_playwright, expect

binary = Path(os.environ['SYNOD_BIN']).resolve(strict=True)
model = os.environ['SYNOD_TEST_MODEL']
edge = Path(os.environ['ProgramFiles(x86)']) / 'Microsoft/Edge/Application/msedge.exe'


def walk(page, temp):
    root = temp / 'Notebook'
    root.mkdir()
    sp.run(['git', 'init', '-q'], cwd=root, check=True)
    env = {k:v for k,v in os.environ.items() if not k.upper().startswith('SYNOD_')}
    env['LOCALAPPDATA'] = str(temp / 'profile')
    if os.environ.get('SYNOD_CODEX_EXE'):
        env['SYNOD_CODEX_EXE'] = os.environ['SYNOD_CODEX_EXE']

    def button(name):
        return page.get_by_role('button', name=name, exact=True).first

    def shot(name):
        assert not secret.search(page.locator('body').inner_text())
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        if os.getenv('SYNOD_SCREENSHOTS'):
            page.screenshot(path=Path(os.environ['SYNOD_SCREENSHOTS']) / (name+'.png'))

    def agents():
        page.locator('.web-model-status').click()
        button('Coding agents').click()
        page.locator('.agent-line').first.wait_for()

    with serve(binary,root,env,grant=False) as (origin,link):
        page.goto(link)
        assert page.request.get(origin+'api/v1/workspace/agents').status == 401
        assert page.request.post(origin+'api/v1/workspace/agents/check',headers={'Origin':origin.rstrip('/')},data={'runner':'codex','model':''}).status == 401
        button('Set up model').click()
        page.locator('#offered-models').select_option(model)
        button('Save model').click()
        page.locator('.web-model').wait_for(state='hidden')
        field = page.get_by_role('textbox', name='Message Synod')
        question = 'What is 2 + 2? Answer in one short sentence.'
        field.fill(question)
        with page.expect_response(lambda r: r.url.endswith('/messages') and r.request.method == 'POST') as sent:
            field.press('Enter')
        assert sent.value.ok and b'"complete"' in sent.value.body()
        expect(page.locator('.web-model-status')).to_contain_text('Reply received')
        expect(page.locator('.composer-chip').filter(has_text=model)).to_contain_text('Chat model')
        shot('chat')
        agents()
        codex = page.locator('.agent-line').filter(has_text='Codex').first
        expect(codex).to_contain_text('Detected')
        codex.get_by_role('button',name='Test Codex',exact=False).click()
        expect(codex).to_contain_text('Ready', timeout=120000)
        page.get_by_role('button',name='Test Local model',exact=False).click()
        expect(page.locator('.agent-line').filter(has_text='Local model')).to_contain_text('Ready', timeout=120000)
        assert not page.evaluate("window.synodWeb.read('capabilities').then(c=>c.workspaceInspection)")
        expect(page.locator('.agent-setup')).to_contain_text('Open project')
        shot('agents')
        page.set_viewport_size({'width':360,'height':800})
        shot('agents-narrow')
        assert page.locator('.web-model').evaluate('el=>el.scrollWidth<=el.clientWidth')
        page.set_viewport_size({'width':1440,'height':900})
        page.keyboard.press('Escape')
        print('PASS chat generation, Codex and local isolated test replies, no folder grant',flush=True)
    for first in [True,False]:
        with serve(binary,root,env) as (_,link):
            page.goto(link)
            page.locator('.run-row').first.click()
            page.get_by_text(question,exact=True).first.wait_for()
            expect(page.locator('.composer-chip').filter(has_text=model)).to_be_visible()
            button('New task').click()
            picker = page.get_by_label('Coding agent',exact=True)
            picker.select_option('codex')
            shot('new-task')
            button('Task settings').click()
            page.get_by_label('Execution profile').select_option('custom')
            page.get_by_label('Reviewer',exact=True).select_option('local')
            page.get_by_label('Reviewer model').fill(model)
            button('Save settings').click()
            button('Coding agents & project roles').click()
            button('Project roles · Single file').click()
            if first:
                for name in ('Boss','Implementer'):
                    page.get_by_label(name,exact=True).select_option(model)
                button('Save roles').click()
            expect(page.locator('.boss-heading [role=status]')).to_have_text('Ready',timeout=25000)
            expect(page.get_by_label('Boss',exact=True)).to_have_value(model)
            shot('roles')
            page.keyboard.press('Escape')
            button('Task settings').click()
            expect(page.get_by_label('Reviewer model')).to_have_value(model)
            page.keyboard.press('Escape')
            expect(picker).to_have_value('codex')
    print('PASS project roles, independent task roles, history and saved model after restart',flush=True)
    (temp/'claude.cmd').write_text('exit /b 1')
    env['PATH'] = str(temp)
    env['SYNOD_AGY_EXE'] = str(temp/'missing'/'agy.exe')
    with serve(binary,root,env) as (_,link):
        page.goto(link)
        agents()
        panel = page.locator('.agent-setup')
        for message in ('Only a script shim','Invalid SYNOD_AGY_EXE','Install opencode.exe'):
            expect(panel).to_contain_text(message)
        assert str(temp) not in panel.inner_text()
        shot('unavailable')
        panel.get_by_role('button',name='New task').click()
        for runner in ('claude','agy','opencode'):
            assert page.locator(f'select[aria-label="Coding agent"] option[value="{runner}"]').is_disabled()
    print('PASS disabled missing runner, shim-only PATH, invalid override, no path leak',flush=True)


with tempfile.TemporaryDirectory() as folder, sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=str(edge),headless=True,timeout=90000)
    page = browser.new_page(viewport={'width':1440,'height':900})
    page.set_default_timeout(30000)
    errors = []
    page.on('pageerror', lambda exc: errors.append(type(exc).__name__))
    try:
        walk(page,Path(folder))
        assert not errors
    except Exception as exc:
        print('FAIL',type(exc).__name__,[f.lineno for f in traceback.extract_tb(exc.__traceback__) if f.filename==__file__],errors,flush=True)
        if os.getenv('SYNOD_SCREENSHOTS') and not secret.search(page.locator('body').inner_text()):
            page.screenshot(path=Path(os.environ['SYNOD_SCREENSHOTS'])/'diagnostic.png')
        raise
    finally:
        browser.close()
