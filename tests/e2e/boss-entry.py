"""Opt-in packaged Windows UI test. All fixtures and authorizations are disposable."""
import os, sys, tempfile, time, traceback, subprocess as sp
from pathlib import Path
from playwright.sync_api import sync_playwright
from private_console import private_console, serve, secret
from windows_picker import choose_project, dialog, user, MANUAL, enter_folder, find_chooser

private_console()
exe = Path(os.environ['SYNOD_BIN']).resolve(strict=True)
shots = Path(os.environ['SYNOD_SCREENSHOTS'])
shots.mkdir(exist_ok=True, parents=True)
edge = Path(os.environ['ProgramFiles(x86)']) / 'Microsoft/Edge/Application/msedge.exe'
goal = 'Check this project and fix the pagination bug.'


def git(root,*args):
    return sp.check_output(['git','-c','user.name=UI','-c','user.email=ui@example.invalid','-c','core.hooksPath=NUL',*args],cwd=root,stderr=sp.DEVNULL)


def shot(name):
    assert not secret.search(page.locator('body').inner_text())
    page.screenshot(path=shots/(name+'.png'), animations='disabled')


def button(name):
    return page.get_by_role('button', name=name, exact=True).first


def enter(root, case):
    root.mkdir()
    git(root,'init','-q')
    (root/'test.js').write_text('console.log("sample")')
    git(root,'add','.')
    git(root,'commit','-qm','Fixture')
    ids=[]
    env={**os.environ,'LOCALAPPDATA':str(root.parent/('profile'+case))}
    if case=='normal':
        env['SYNOD_CLAUDE_EXE']=str(root/'missing.exe')
    with serve(exe,root,env,grant=False,on_launch=ids.append) as (_,link):
        page.goto(link)
        chat=page.locator('.chat-shell textarea').first
        chat.fill(goal)
        boss=button('Boss AI · Open project')
        pid=ids[0]
        print('composer ready',case,flush=True)
        if case=='normal':
            boss.focus()
            page.keyboard.press('Enter')
            hwnd=dialog(pid)
            page.get_by_text('Choose a project in the Windows dialog.',exact=False).wait_for()
            assert boss.is_disabled()
            assert page.evaluate("window.synodWeb.workspace.open().then(()=>false,e=>e.code)")=='workspace_busy'
            assert find_chooser(pid)==[hwnd]
            shot('02-choosing')
            user.PostMessageW(hwnd,0x10,0,0)
            page.locator('.chat-project:enabled').first.wait_for()
            page.wait_for_timeout(160)
            assert not page.locator('.task-notice[role=alert]').count()
            assert chat.input_value()==goal
            assert page.evaluate("document.activeElement.matches('.chat-project, textarea')")
            print('PASS cancel, focus, draft and duplicate dialog guard',flush=True)
            page.locator('.web-model-status').click()
            button('Coding agents').click()
            use=button('Use Claude Code for task')
            use.wait_for()
            assert use.is_disabled()
            page.get_by_text('Invalid SYNOD_CLAUDE_EXE',exact=False).wait_for()
            shot('03-invalid')
            page.keyboard.press('Escape')
        if case=='spaces':
            shot('01-chat')
        boss.click()
        choose_project(page,pid,root)
        print('PASS authorized',case,flush=True)
        assert page.get_by_label('Project task',exact=True).input_value()==goal
        assert button('Create plan').is_visible()
        assert not (awaited:=page.evaluate('window.synodWeb.workspace.tasks().then(r=>r.history.length)')),awaited
        shot('04-ready-'+case)
        button('Back to chat').click()
        assert chat.input_value()==goal
        print('PASS draft handoff without sending or starting work',flush=True)

def timeout_and_deny(tmp):
    # Hold a disposable directory open exclusively during final confirmation.
    # This triggers a genuine Windows sharing violation without changing ACLs.
    import win32file
    root=tmp/'Blocked folder'
    root.mkdir()
    ids=[]
    (tmp/'neutral').mkdir()
    with serve(exe,tmp/'neutral',{**os.environ,'LOCALAPPDATA':str(tmp/'denial-profile')},grant=False,on_launch=ids.append) as (_,link):
        page.goto(link)
        chat=page.locator('.chat-shell textarea').first
        chat.fill(goal)
        # Force just the timeout transport result to exercise the recovery UI without waiting a minute.
        def expire(route):
            if route.request.method=='POST':
                route.fulfill(status=400,json={'error':{'code':'selection_timeout'}})
            else:
                route.continue_()
        page.route('**/workspace/open',expire)
        button('Boss AI · Open project').click()
        pid=ids[0]
        page.get_by_text('The Windows folder dialog timed out.',exact=False).wait_for(timeout=85000)
        page.unroute('**/workspace/open',expire)
        assert chat.input_value()==goal
        print('PASS controlled timeout result',flush=True)
        button('Enter folder path').click()
        hwnd=dialog(pid,MANUAL)
        enter_folder(hwnd,root)
        consent=dialog(pid,MANUAL,hwnd)
        # Only accept this exact disposable fixture, even if the shell ignores typed input.
        length=2048
        import ctypes
        text=ctypes.create_unicode_buffer(length)
        from windows_picker import callback
        labels=[]
        @callback
        def read(handle,_):
            user.SendMessageW(handle,0xD,length,text)
            labels.append(text.value)
            return True
        user.EnumChildWindows(consent,read,0)
        assert any(s.endswith(str(root)) for s in labels)
        lock=win32file.CreateFile(str(root),win32file.GENERIC_READ,0,None,win32file.OPEN_EXISTING,0x02000000,None)
        try:
            user.PostMessageW(consent,0x111,6,0)
            page.get_by_text('Synod could not read this folder.',exact=False).wait_for()
        finally:
            lock.Close()
        assert not page.evaluate("window.synodWeb.read('capabilities').then(c=>c.workspaceInspection)")
        assert chat.input_value()==goal
        shot('denied')
        button('Retry').click()
        choose_project(page,pid,root)
        assert page.get_by_label('Project task',exact=True).input_value()==goal
        print('PASS exclusive folder denied, no grant, retry reopened folder with draft',flush=True)


try:
    with tempfile.TemporaryDirectory(prefix='Synod-UI-') as tmp, sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=str(edge),headless=True, timeout=85000)
        page=browser.new_page(viewport={'width':1360,'height':840})
        page.set_default_timeout(35000)
        page.on('response',lambda r: print('workspace',r.request.method,r.status,flush=True) if r.url.endswith('/workspace/open') and r.request.method=='POST' else None)
        page.on('requestfailed',lambda r: print('failed',r.request.method if hasattr(r,'request') else r.method,r.failure,flush=True) if r.url.endswith('/workspace/open') else None)
        try:
            enter(Path(tmp)/'Repo','normal')
            enter(Path(tmp)/'Reading list','spaces')
            timeout_and_deny(Path(tmp))
        except Exception:
            shot('diagnostic')
            raise
        finally:
            browser.close()
except Exception as exc:
    print('FAIL',type(exc).__name__,[(Path(f.filename).name,f.lineno) for f in traceback.extract_tb(exc.__traceback__) if 'e2e' in f.filename])
    sys.exit(1)
