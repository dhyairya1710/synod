"""One-turn Windows chat comparison using only synthetic messages and usage metadata."""
import hashlib
import json
import os
import subprocess as sp
import tempfile
import threading
import time
from pathlib import Path
from playwright.sync_api import sync_playwright
from private_console import private_console, serve
from phase5 import MODELS

MODEL = MODELS['codex']
MESSAGE = ("Given const cursor = ' +x&y=/'; in TypeScript, what does "
           "new URLSearchParams({limit:'20', cursor}).toString() return? "
           "No tools. Return only the exact query string without quotes or Markdown.")
EXPECTED = "limit=20&cursor=+%2Bx%26y%3D%2F"


def direct(env, cwd):
    args = ['app-server', '--stdio', '-c', 'model_provider="openai"', '-c',
            'web_search="disabled"', '-c', 'mcp_servers={}']
    for feature in ['shell_tool', 'apps', 'multi_agent', 'plugins', 'hooks', 'memories', 'image_generation']:
        args.extend(['--disable', feature])
    proc = sp.Popen([env['SYNOD_CODEX_EXE'], *args], env=env, cwd=cwd,
                    stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.DEVNULL, creationflags=sp.CREATE_NO_WINDOW)
    deadline = threading.Timer(120, proc.kill)
    deadline.start()

    def send(n, method, params):
        data = dict(method=method, params=params)
        if n:
            data['id'] = n
        proc.stdin.write((json.dumps(data)+'\n').encode())
        proc.stdin.flush()
        if n:
            for line in proc.stdout:
                msg = json.loads(line)
                if msg.get('id') == n:
                    return msg['result']
            raise RuntimeError('RPC ended')

    try:
        send(1, 'initialize', dict(clientInfo=dict(name='synod', version='0.1.1'),
                                   capabilities=dict(experimentalApi=True)))
        send(None, 'initialized', {})
        assert send(2, 'account/read', dict(refreshToken=False))['account']['type']
        models = send(3, 'model/list', dict(modelProvider='openai', limit=100, includeHidden=False))
        assert MODEL in [m['model'] for m in models['data']]
        t = send(4, 'thread/start', dict(model=MODEL, modelProvider='openai',
                 allowProviderModelFallback=False, approvalPolicy='never', sandbox='read-only',
                 ephemeral=True, environments=[], config=dict(web_search='disabled', mcp_servers={}),
                 baseInstructions='Respond only with text. Never call tools, inspect the environment, access files or run commands.'))
        assert t['model'] == MODEL and t['sandbox']['type'] == 'readOnly'
        tid = t['thread']['id']
        send(5, 'turn/start', dict(threadId=tid, environments=[], input=[dict(type='text', text=MESSAGE)]))
        text = ''
        for line in proc.stdout:
            msg = json.loads(line)
            if 'id' in msg and 'method' in msg:
                raise RuntimeError('Unexpected request')
            params = msg.get('params', {})
            if params.get('threadId') != tid:
                continue
            if msg['method'] == 'item/started':
                assert params['item']['type'] in ('userMessage', 'reasoning', 'plan', 'agentMessage')
            if msg['method'] == 'item/completed' and params['item']['type'] == 'agentMessage':
                text = params['item']['text']
            if msg['method'] == 'turn/completed':
                assert params['turn']['status'] == 'completed'
                return text
        raise RuntimeError('Incomplete')
    finally:
        deadline.cancel()
        proc.stdin.close()
        try:
            proc.wait(timeout=5)
        except sp.TimeoutExpired:
            proc.kill()
            proc.wait()


def test(tmp, meter, binary, side, i, row, browser):
    home = tmp / (side + str(i))
    home.mkdir()
    (home / 'profile').mkdir()
    work = home / 'scratch'
    work.mkdir()
    counts = home / 'counts.json'
    env = {k:v for k,v in os.environ.items() if not k.startswith('SYNOD_CHAT_')}
    env.update(BENCH_NATIVE_CODEX=os.environ['SYNOD_CODEX_EXE'], SYNOD_CODEX_EXE=str(meter),
               LOCALAPPDATA=str(home / 'profile'), BENCH_COUNTS=str(counts))
    if side == 'direct':
        start = time.monotonic()
        answer = direct(env, work)
        row['seconds'] = round(time.monotonic() - start, 3)
    else:
        with serve(binary, work, env, grant=False) as (_, link):
            page = browser.new_page()
            page.goto(link)
            page.wait_for_function('() => !!window.synodWeb?.conversations')
            thread = page.evaluate("""async model => {
                try {
                    await window.synodWeb.chatModel.set(model)
                    return (await window.synodWeb.conversations.create()).id
                } catch (e) { return {error: e.code || e.name} }
            }""", '@codex/'+MODEL)
            if isinstance(thread, dict):
                row.update(thread)
                return
            assert thread
            start = time.monotonic()
            res = page.evaluate("""async input => {
                input.requestId=crypto.randomUUID()
                try {
                    return await window.synodWeb.conversations.send(input,()=>{})
                } catch(e) { return {error:e.code} }
            }""", dict(model='@codex/'+MODEL, conversationId=thread, content=MESSAGE))
            row['seconds'] = round(time.monotonic() - start, 3)
            row['error'] = res.get('error')
            answer = res.get('content', '')
            page.close()
    row['passed'] = answer.strip() == EXPECTED
    if counts.exists():
        row.update(json.loads(counts.read_text()))


if __name__ == '__main__':
    if os.environ.get('SYNOD_BENCH_LIVE') != 'yes' or not __debug__:
        raise SystemExit('Explicit opt-in required.')
    private_console()
    binary = Path(os.environ['SYNOD_BIN'])
    folder = Path(os.environ['SYNOD_BENCH_DIR']) / os.environ['SYNOD_ROUND']
    folder.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as path, sync_playwright() as pw:
        root = Path(path)
        meter = root / 'codex.exe'
        csc = Path(os.environ['WINDIR']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
        sp.run([csc, '/nologo', '/r:System.Web.Extensions.dll', '/out:'+str(meter),
                Path(__file__).with_name('phase5-meter.cs')], check=True)
        browser = pw.chromium.launch(executable_path=str(Path(os.environ['ProgramFiles(x86)']) /
                                                        'Microsoft/Edge/Application/msedge.exe'))
        for i in range(1, 4):
            for side in (['synod', 'direct'] if i % 2 else ['direct', 'synod']):
                dest = folder / f'codex-chat-{side}-{i}.json'
                if dest.exists():
                    continue
                row = dict(case='chat', repeat=i, model=MODEL, runner='codex', side=side, passed=False,
                           calls=1, retries=0, binary=hashlib.sha256(binary.read_bytes()).hexdigest())
                try:
                    test(root, meter, binary, side, i, row, browser)
                except Exception as exc:
                    import traceback
                    row.update(exception=type(exc).__name__, lines=[f.lineno for f in traceback.extract_tb(exc.__traceback__)])
                row['reported_calls'] = int('input' in row)
                dest.write_text(json.dumps(row, indent=2)+'\n')
                print(dest.stem, row.get('input'), row.get('output'), row.get('error'),
                      row.get('exception'), row.get('lines'), row['passed'], flush=True)
                if not row['reported_calls']:
                    raise SystemExit(2)
        browser.close()
