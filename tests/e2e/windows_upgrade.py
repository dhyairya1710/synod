"""Seed and reopen a real preview profile using a local, deterministic provider."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright, expect

from private_console import serve


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def snapshot(profile):
    # Exclude installed binaries, which change on upgrade and disappear on uninstall.
    return {str(p.relative_to(profile)): digest(p) for p in profile.rglob('*')
            if p.is_file() and p.relative_to(profile).parts[0] != 'bin'}


def exercise(preview, install, data, work, log):
    """The caller owns a new account or a temporary LOCALAPPDATA directory."""
    project = work / 'Field notes'
    target = project / 'src/settings.json'
    target.parent.mkdir(parents=True)
    original = '{"pageSize":10}\n'
    target.write_bytes(original.encode())
    question = 'How should I change my page size?'
    reply = 'Review the page size before applying it.'
    task = 'Show 24 entries per page.'
    model = 'fixture/editor'
    calls = []

    class Fixture(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps({'data': [{'id': model}]}).encode())

        def do_POST(self):
            payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            message = payload['messages'][-1]['content']
            if message == question:
                answer = reply
            elif 'What steps should the developer take?' in message:
                answer = 'Change the page size to 24 and check the result.'
            else:
                assert json.loads(message)['text'] == original
                answer = json.dumps({'text': original.replace('10', '24')})
            calls.append(answer)
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.end_headers()
            body = json.dumps({'choices': [{'delta': {'content': answer}}]})
            self.wfile.write(f'data: {body}\n\ndata: [DONE]\n\n'.encode())

    profile = data / 'synod'
    backup = work / 'Profile backup'
    edge = Path(os.environ['ProgramFiles(x86)']) / 'Microsoft/Edge/Application/msedge.exe'
    with ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as http, sync_playwright() as pw:
        threading.Thread(target=http.serve_forever, daemon=True).start()
        env = {**os.environ, 'LOCALAPPDATA': str(data), 'SYNOD_CHAT_STREAM': '1',
               'SYNOD_CHAT_URL': f'http://127.0.0.1:{http.server_port}/v1/chat/completions',
               'SYNOD_CHAT_KEY': 'fixture-key-only'}
        browser = pw.chromium.launch(executable_path=str(edge), headless=True, timeout=90000)

        def button(name):
            return page.get_by_role('button', name=name, exact=True).first

        def review():
            button('Approve and apply').wait_for()
            button('Unified').click()
            diff = page.locator('.rc-diff-pane')
            for token in ('pageSize', '10', '24'):
                expect(diff).to_contain_text(token)
            assert target.read_bytes() == original.encode()
            return page.evaluate("""async () => {
                const w = window.synodWeb.workflows;
                const list = await w.list();
                const run = list.runs[0];
                return [run.id, await w.proposal(run.id)];
            }""")

        log('Seeding preview through chat and single-file UI')
        with serve(preview, project, env) as (_, link):
            page = browser.new_page()
            page.set_default_timeout(60000)
            page.goto(link)
            button('Set up model').click()
            page.get_by_label('Model ID', exact=True).fill(model)
            button('Save model').click()
            page.get_by_label('Model ID', exact=True).wait_for(state='hidden')
            field = page.get_by_role('textbox', name='Message Synod')
            field.fill(question)
            field.press('Enter')
            try:
                page.get_by_text(reply, exact=True).first.wait_for(timeout=20000)
            except Exception:
                log('Preview replies ' + str(len(calls)))
                raise
            field.fill(task)
            button('Boss AI').click()
            button('src').click()
            button('settings.json').click()
            panel = page.locator('.boss-composer')
            page.locator('.project-preview pre').wait_for()
            panel.get_by_text('Detected', exact=True).wait_for()
            for role in ['Boss', 'Implementer']:
                panel.get_by_label(role, exact=True).select_option(model)
            button('Save roles').click()
            panel.get_by_text('Ready', exact=True).wait_for()
            page.get_by_role('textbox', name='Development task').fill(task)
            button('Ask Boss AI').click()
            button('Start Implementer').click()
            proposal = review()
            assert len(calls) == 3
            page.close()
        before = snapshot(profile)
        assert any(name.endswith('conversations.sqlite3') for name in before)
        shutil.copytree(profile, backup, ignore=shutil.ignore_patterns('bin'))
        assert snapshot(backup) == before
        log('PASS closed-server profile backup verified by SHA-256')
        candidate = install()
        assert snapshot(profile) == before
        with serve(candidate, project, env) as (_, link):
            page = browser.new_page()
            page.set_default_timeout(60000)
            page.goto(link)
            button('New task').wait_for()
            page.locator('.run-row[title]').first.click()
            page.get_by_text(question, exact=True).first.wait_for()
            page.get_by_text(reply, exact=True).first.wait_for()
            log('PASS reopened question and answer')
            button('Review Centre').click()
            page.locator('.review-queue .run-row').filter(has_text=task).click()
            assert review() == proposal
            assert len(calls) == 3 and snapshot(backup) == before
            log('PASS reopened exact pending single-file proposal without a replay or write')
            page.close()
        browser.close()
        http.shutdown()
    return candidate
