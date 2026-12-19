"""Windows Edge readiness checks. By default only a synthetic native executable runs.
Set SYNOD_LIVE_PREFLIGHT=agy for a single billed Test against installed Antigravity.
"""
import json
import os
import subprocess as sp
import tempfile
import traceback
from pathlib import Path

from playwright.sync_api import sync_playwright, expect
from private_console import private_console, serve

FIXTURE = r'''
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

class Fixture {
    static int Main(string[] args) {
        var root = AppDomain.CurrentDomain.BaseDirectory;
        string mode = File.ReadAllText(Path.Combine(root, "mode"));
        if (Environment.GetEnvironmentVariable("SYNOD_CHAT_KEY") != null) return 32;
        if (args.Length == 1 && args[0] == "--version") {
            File.WriteAllLines(Path.Combine(root, "started"), new [] {
                Process.GetCurrentProcess().Id.ToString(), Environment.CurrentDirectory
            });
            if (mode == "slow") Thread.Sleep(13000);
            if (mode == "timeout") Thread.Sleep(90000);
            if (mode == "exit") { Console.Error.WriteLine("fixture-private"); return 7; }
            Console.WriteLine(mode == "invalid" ? "fixture-private" :
                              mode == "old" ? "1.5.0" : "1.6.1");
            return 0;
        }
        File.AppendAllText(Path.Combine(root, "turns"), "x");
        Console.In.ReadToEnd();
        if (mode == "login") { Console.Error.WriteLine("UNAUTHENTICATED fixture-private"); return 1; }
        Console.WriteLine("{\"event\":\"result\",\"result\":{\"status\":\"SUCCESS\",\"response\":\"OK\"}}");
        return 0;
    }
}
'''


def test(page, root, live):
    binary = Path(os.environ['SYNOD_BIN']).resolve(strict=True)
    env = {k:v for k,v in os.environ.items() if not k.startswith('SYNOD_CHAT_')}
    env['LOCALAPPDATA'] = str(root / 'profile')
    if not live:
        compiler = Path(os.environ['SystemRoot']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
        (root / 'runner.cs').write_text(FIXTURE)
        sp.run([compiler, '/nologo', '/out:agy.exe', 'runner.cs'], cwd=root, check=True)
        exe = root / 'agy.exe'
        env['SYNOD_AGY_EXE'] = str(exe)
        env['SYNOD_CHAT_KEY'] = 'fixture-private'
    with serve(binary, root, env, grant=False) as (_, link):
        page.goto(link)
        page.get_by_role('button', name='Set up model', exact=True).first.click()
        page.get_by_role('button', name='Coding agents', exact=True).first.click()
        agy = page.locator('.agent-line').filter(has_text='Antigravity').first
        expect(agy).to_contain_text('Detected', timeout=15000)

        def probe(case, status, hint, stage):
            if not live:
                (root / 'mode').write_text(case)
            with page.expect_response(lambda r: r.url.endswith('/agents/check'), timeout=120000) as event:
                agy.get_by_role('button', name='Test Antigravity').click()
            result = event.value.json()
            assert set(result) == {'status','runner','version','runnerVersion','stage','elapsedMs','exit','versionMs'}
            assert 'fixture-private' not in json.dumps(result)
            assert result['runner'] == 'agy'
            assert result['version'] == 1  # Workspace protocol version is reserved.
            assert result['runnerVersion'] in ('', '1.5.0', '1.6.1')
            print(case, json.dumps(result), flush=True)
            assert result['status'] == status and result['stage'] == stage
            expect(agy).to_contain_text(hint)
            expect(agy.locator('[role=status]')).to_have_attribute('data-verified', str(status=='verified').lower())
            assert 'fixture-private' not in page.locator('body').inner_text()
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            return result

        if live:
            probe('live', 'verified', 'Ready', 'generation')
            return

        import psutil
        for case, status, hint in [
            ('invalid','agent_version_invalid','unreadable version'),
            ('exit','agent_version_failed','exited unsuccessfully'),
            ('old','agent_version','Unsupported CLI version'),
            ('timeout','agent_version_timeout','agy --version'),
        ]:
            result = probe(case, status, hint, 'version')
            assert not (root / 'turns').exists()
            pid, scratch = (root / 'started').read_text().splitlines()
            assert not psutil.pid_exists(int(pid)) and not Path(scratch).exists()
            if case == 'timeout':
                assert 24000 <= result['versionMs'] < 35000
        page.set_viewport_size({'width':360,'height':800})
        assert probe('slow','verified','Ready','generation')['versionMs'] >= 13000
        probe('login','agent_login','agy login','generation')
        assert (root / 'turns').read_text() == 'xx'
        exe.write_bytes(b'no executable')
        probe('broken','agent_launch','launch permissions','version')
        exe.unlink()
        probe('gone','invalid_agent_path','Invalid coding agent executable path','setup')


if __name__ == '__main__':
    if not __debug__:
        raise SystemExit('Assertions are required.')
    private_console()
    edge = Path(os.environ['ProgramFiles(x86)']) / 'Microsoft/Edge/Application/msedge.exe'
    try:
        with tempfile.TemporaryDirectory(prefix='Synod-Preflight-') as temp, sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=str(edge), headless=True)
            page = browser.new_page()
            test(page, Path(temp), os.environ.get('SYNOD_LIVE_PREFLIGHT') == 'agy')
            browser.close()
    except Exception as err:
        print('FAIL', type(err).__name__, [f.lineno for f in traceback.extract_tb(err.__traceback__)
                                          if f.filename == __file__], flush=True)
        raise SystemExit(1)
    print('PASS')
