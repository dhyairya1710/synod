"""Controlled model inventory only. Verify saved single-file roles never cross project grants."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import tempfile
import threading

from playwright.sync_api import sync_playwright
from private_console import private_console, serve

private_console()


class Inventory(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        assert self.path == '/v1/models'
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(b'{"data":[{"id":"red"},{"id":"blue"}]}')


def test_projects(page, tmp, port):
    binary = Path(os.environ['SYNOD_BIN']).resolve(strict=True)
    env = {k:v for k,v in os.environ.items() if not k.upper().startswith('SYNOD_')}
    env.update(LOCALAPPDATA=str(tmp / 'profile'),
               SYNOD_CHAT_URL=f'http://127.0.0.1:{port}/v1/chat/completions')
    for fresh in [True, False]:
        for boss, implementer in [('red','blue'), ('blue','red')]:
            root = tmp / boss
            root.mkdir(exist_ok=True)
            team = dict(boss=boss, implementer=implementer)
            with serve(binary, root, env) as (_, link):
                page.goto(link)
                page.get_by_role('button', name='New task', exact=True).first.wait_for()
                def saved():
                    return page.evaluate('async () => (await window.synodWeb.workflows.roles()).saved')
                team['provider']=page.evaluate('async () => (await window.synodWeb.workflows.roles()).provider')
                if fresh:
                    assert not saved()
                    page.evaluate('team => window.synodWeb.workflows.saveRoles(team)', team)
                current = saved()
                assert all(current[k] == v for k,v in team.items())
                page.get_by_role('button', name='New task', exact=True).first.click()
                page.get_by_role('button', name='Task settings', exact=True).click()
                page.get_by_label('Execution profile').select_option('custom')
                for name in ['Planner', 'Implementer', 'Reviewer']:
                    page.get_by_label(name, exact=True).select_option('local')
                    page.get_by_label(name+' model', exact=True).fill(implementer)
                page.get_by_role('button', name='Save settings', exact=True).click()
                assert saved() == current
                page.get_by_role('button', name='Task settings', exact=True).click()
                assert page.get_by_label('Planner model', exact=True).input_value() == implementer
                page.keyboard.press('Escape')
    print('PASS two project grants, distinct saved roles after restart, task overrides independent')


if __name__ == '__main__':
    edge = Path(os.environ['ProgramFiles(x86)']) / 'Microsoft/Edge/Application/msedge.exe'
    with ThreadingHTTPServer(('127.0.0.1',0), Inventory) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as d, sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=str(edge),headless=True)
                try:
                    test_projects(browser.new_page(),Path(d),server.server_port)
                except Exception as exc:
                    import traceback
                    print('FAIL',type(exc).__name__,[f.lineno for f in traceback.extract_tb(exc.__traceback__) if f.filename==__file__],flush=True)
                    raise
                browser.close()
        finally:
            server.shutdown()
