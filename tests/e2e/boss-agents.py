import os, sys, tempfile,time, traceback, json
from pathlib import Path
from playwright.sync_api import sync_playwright
from private_console import private_console,serve,secret
private_console()
rootout=Path(os.environ['SYNOD_SCREENSHOTS']);rootout.mkdir(parents=True,exist_ok=True)
exe=Path(os.environ['SYNOD_BIN']).resolve(strict=True)
snap={}
def save():
 data=json.dumps(snap,indent=2)
 assert not secret.search(data)
 (rootout/'runners.json').write_text(data)
try:
 with tempfile.TemporaryDirectory() as temp, sync_playwright() as pw:
    root=Path(temp)/'repo';root.mkdir()
    edge=Path(os.environ['ProgramFiles(x86)']) / 'Microsoft/Edge/Application/msedge.exe'
    browser=pw.chromium.launch(executable_path=str(edge), headless=True,timeout=80000)
    page=browser.new_page(viewport={'width':1360,'height':850})
    page.set_default_timeout(30000)
    with serve(exe,root,{**os.environ,'LOCALAPPDATA':str(root.parent/'profile')}) as (_,link):
      page.goto(link)
      def b(name):
        return page.get_by_role('button',name=name,exact=True).first
      b('New task').click()
      picker=page.get_by_label('Coding agent',exact=True)
      picker.wait_for()
      snap['discovery']=page.evaluate('window.synodWeb.workspace.agents()')
      snap['available']=page.evaluate('window.synodWeb.workspace.tasks().then(r=>r.agents)')
      save()
      for rid,label in [('codex','Codex'),('codex-api','Codex · Restricted API'),('claude','Claude Code'),('agy','Antigravity'),('opencode','OpenCode')]:
       if rid not in snap['available']:continue
       b('Coding agents & project roles').click()
       with page.expect_response(lambda r:r.url.endswith('/agents/eligibility'),timeout=42000) as res:
         b('Check '+label).click()
       data=res.value.json()
       snap[rid]={'local':data}
       save()
       assert data.get('requests')==0
       b('Check '+label).wait_for()
       if data['status']=='eligible':
        if os.getenv("SYNOD_BOSS_LIVE_TESTS")=="1":
          with page.expect_response(lambda r:r.url.endswith('/agents/check'),timeout=78000) as live:
            b('Test '+label).click()
          snap[rid]['live']=live.value.json()
          save()
          b('Test '+label).wait_for()
        if b('Use '+label+' for task').is_enabled():
          b('Use '+label+' for task').click()
          page.locator('.web-model').wait_for(state='hidden',timeout=35000)
          assert picker.input_value()==rid
          snap[rid]['selected']=True
          save()
          continue
       assert not b('Use '+label+' for task').is_enabled()
       page.keyboard.press('Escape')
       snap[rid]['selected']=False
       save()
      page.screenshot(path=rootout/'assignment.png')
    browser.close()
except Exception as exc:
 print('FAIL',type(exc).__name__,[f.lineno for f in traceback.extract_tb(exc.__traceback__) if f.filename==__file__]);sys.exit(1)
print('PASS installed agent checks')
