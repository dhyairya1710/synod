"""Opt-in Edge acceptance. Run the installed binary with a disposable loopback model."""
import json, os, sys, tempfile, threading, traceback
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright, expect
from private_console import private_console, serve, secret

private_console()
exe=Path(os.environ['SYNOD_BIN']).resolve(strict=True)
edge=Path(os.environ['ProgramFiles(x86)'])/'Microsoft/Edge/Application/msedge.exe'
shots=Path(os.environ['SYNOD_SCREENSHOTS'])
shots.mkdir(exist_ok=True,parents=True)
arrived=threading.Event()
release=threading.Event()
calls=[]


class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.end_headers()
        self.wfile.write(b'{"data":[{"id":"example"}]}')

    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        text=body['messages'][-1]['content']
        calls.append(text)
        if text=='Simulate error':
            self.send_error(503)
            return
        self.send_response(200)
        self.send_header('Content-Type','text/event-stream')
        self.end_headers()
        arrived.set()
        release.wait(35)
        try:
            self.wfile.write(b'data: {"choices":[{"delta":{"content":"First text"}}]}\n\n')
            self.wfile.flush()
            threading.Event().wait(.9)
            self.wfile.write(b'data: [DONE]\n\n')
        except OSError:
            pass


def button(name):
    return page.get_by_role('button',name=name,exact=True).first


def shot(file):
    assert not secret.search(page.locator('body').inner_text())
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    page.screenshot(path=shots/(file+'.png'))


def run(tmp):
    env={**os.environ,'LOCALAPPDATA':str(tmp/'profile'),'SYNOD_CHAT_STREAM':'1',
         'SYNOD_CHAT_URL':f'http://127.0.0.1:{server.server_port}/v1/chat/completions'}
    env.pop('SYNOD_CHAT_KEY',None)
    (tmp/'cwd').mkdir()
    (tmp/'profile').mkdir()
    with serve(exe,tmp/'cwd',env,grant=False) as (_,link):
        page.goto(link)
        page.locator('.web-model-status').click()
        page.locator('#browser-model').fill('example')
        button('Save model').click()
        page.locator('.web-model').wait_for(state='hidden')
        field=page.get_by_role('textbox',name='Message Synod')
        field.fill('check this project and fix the pagination bug')
        field.press('Shift+Enter')
        assert field.input_value().endswith('\n') and not calls
        field.press('Enter')
        dots=page.locator('.chat-waiting')
        expect(dots).to_have_count(1)
        expect(button('Stop response')).to_be_visible()
        assert arrived.wait(12)
        expect(page.locator('.chat-announcement')).to_have_text('Working')
        assert page.locator('.working-dots i').count()==3
        assert page.locator('.working-dots i').first.evaluate("e=>getComputedStyle(e).animationName")!='none'
        shot('working')
        page.emulate_media(reduced_motion='reduce')
        assert page.locator('.working-dots i').first.evaluate("e=>getComputedStyle(e).animationName")=='none'
        page.set_viewport_size({'width':360,'height':800})
        shot('working-reduced')
        release.set()
        page.get_by_text('First text',exact=True).first.wait_for()
        expect(dots).to_have_count(0)
        expect(button('Stop response')).not_to_be_visible()
        page.set_viewport_size({'width':1360,'height':850})
        print('PASS first turn, keyboard, working, reduced motion, reply',flush=True)
        arrived.clear()
        release.clear()
        field.fill('Cancel this')
        field.press('Enter')
        assert arrived.wait(12)
        button('Stop response').click()
        expect(dots).to_have_count(0,timeout=12000)
        release.set()
        field.fill('Simulate error')
        field.press('Enter')
        expect(page.get_by_role('alert').first).to_be_visible(timeout=20000)
        expect(dots).to_have_count(0)
        print('PASS failure and stop remove Working',flush=True)
        before=len(calls)
        arrived.clear()
        release.clear()
        page.locator('.web-model-status').click()
        button('Coding agents').click()
        button('Test Local model').click()
        assert arrived.wait(12)
        button('Cancel test').wait_for()
        expect(page.locator('.check-timing')).to_contain_text('elapsed')
        shot('checking')
        button('Cancel test').click()
        expect(page.locator('.agent-line').filter(has_text='Local model').last).to_contain_text('Cancelled',timeout=18000)
        assert len(calls)==before+1
        print('PASS one explicit live test and cancellation',flush=True)


server=ThreadingHTTPServer(('127.0.0.1',0),Fixture)
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=str(edge),headless=True,timeout=80000)
        page=browser.new_page(viewport={'width':1360,'height':850},reduced_motion='no-preference')
        page.set_default_timeout(24000)
        try:
            run(Path(tmp))
        except Exception:
            shot('chat-diagnostic')
            raise
        finally:
            browser.close()
except Exception as exc:
    print('FAIL',type(exc).__name__,[f.lineno for f in traceback.extract_tb(exc.__traceback__) if f.filename==__file__])
    sys.exit(1)
finally:
    release.set()
    server.shutdown()
