"""Unprivileged part of the disposable Windows Actions job. Never use a developer profile."""
import ctypes
import os
from pathlib import Path
import platform
import runpy
import shutil
import socket
import subprocess as sp
import time
import traceback
import urllib.request
import zipfile

import win32console as console
import pywintypes
from windows_upgrade import exercise, digest, snapshot

here = Path(__file__).resolve().parent
shell = runpy.run_path(str(here / 'windows-bare-launch.py'))
fresh = shell['user_environment']
logfile = here / 'result.txt'


def log(text):
    with logfile.open('a', encoding='utf-8') as out:
        print(text, file=out)


def require(condition, detail):
    if not condition:
        raise AssertionError(detail)


def run(*args, cwd=None, env=None):
    result = sp.run(args, env=env, cwd=cwd, capture_output=True, timeout=120)
    if result.returncode:
        log(f'{Path(args[0]).name} exit {result.returncode}')
        raise RuntimeError('nonzero exit')
    return result.stdout.decode(errors='replace').strip()


def verify(exe):
    require(digest(exe) == (here / 'expected.txt').read_text().strip(), 'wrong executable hash')
    log('PASS executable SHA-256 ' + digest(exe))


def ctrl_c(reader, writer, server, port, cwd):
    console.GenerateConsoleCtrlEvent(0, 0)
    server.wait(timeout=15)
    with socket.socket() as s:
        s.settimeout(4)
        require(s.connect_ex(('127.0.0.1', port)) == 10061, 'listener survived')
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        text = shell['screen'](reader)
        if text.endswith(f'PS {cwd}>'):
            log('PASS Ctrl+C returned to PowerShell and closed the verified listener')
            return
        if 'Terminate batch job' in text[-120:]:
            shell['type_line'](writer, 'Y')
        time.sleep(0.25)
    raise TimeoutError('prompt')


def launch(cmd, exe, folder, env, restricted=False):
    import psutil
    import re
    with shell['powershell'](folder, restricted, env) as (reader, writer):
        shell['wait_for'](reader, re.escape(f'PS {folder}>') + '$', 45)
        log(f'Fresh Windows PowerShell, {cmd}, restricted={restricted}')
        shell['type_line'](writer, cmd)
        try:
            m = shell['wait_for'](reader, r'Synod listening on http://127\.0\.0\.1:(\d+)/', 45)
        except RuntimeError:
            if 'PSSecurityException' in shell['screen'](reader) and cmd == 'synod':
                log('BLOCKED bare synod by script policy')
                return False
            raise
        port = int(m[1])
        pids = console.GetConsoleProcessList()
        servers = [psutil.Process(pid) for pid in pids if psutil.Process(pid).name().lower() == 'synod.exe']
        require(len(servers) == 1 and exe.samefile(servers[0].exe()), 'another install ran')
        server = servers[0]
        verify(Path(server.exe()))
        require(any(c.status == 'LISTEN' and c.laddr == ('127.0.0.1', port)
                    for c in server.net_connections(kind='tcp4')), 'wrong listener')
        log('PASS process path ' + server.exe() + ' and matching loopback listener')
        try:
            # Nothing in the harness navigates the launch URL or consumes its ticket.
            # An authenticated history request must come from the OS browser.
            observed = shell['check_browser'](port)
            require(server.pid == observed.pid, 'wrong browser target')
            client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with client.open(f'http://127.0.0.1:{port}/synod.js', timeout=10) as ui:
                body = ui.read()
                require(b'Coding agents' in body and b'Review Centre' in body, 'wrong UI')
            log('PASS automatic browser handoff, history request and redesigned JS')
        finally:
            ctrl_c(reader, writer, server, port, folder)
    return True


def check():
    require(not ctypes.windll.shell32.IsUserAnAdmin(), 'requires standard user')
    require(platform.machine().lower() == 'amd64', 'requires x64')
    import win32api
    require(win32api.GetUserName().lower().startswith('synodci'), 'CI test account only')
    route = (here / 'route.txt').read_text().strip()
    if route == 'upgrade':
        from private_console import private_console
        private_console()
    env = fresh()
    os.environ.clear()
    os.environ.update(env)
    data = Path(env['LOCALAPPDATA'])
    profile = data / 'synod'
    require(not profile.exists(), 'profile must be new')
    work = Path(env['USERPROFILE']) / 'Synod trial'
    work.mkdir()
    folder = work / 'Unrelated folder'
    folder.mkdir()
    previous = env['Path']
    log(f'{platform.platform()} x64, non-admin, fresh account, {route}')
    system = Path(env['SystemRoot']) / 'System32'
    base = [system, system.parent, system / 'WindowsPowerShell/v1.0']
    node = Path((here / 'node.txt').read_text().strip())
    # Preserve the actual user PATH additions. Build tools on the hosted VM
    # are deliberately unavailable to the MSI and ZIP launch environments.
    def clean():
        block = fresh()
        if route == 'npm':
            return block
        extra = [Path(x) for x in block['Path'].split(';') if x and x not in previous.split(';')]
        block['Path'] = os.pathsep.join(map(str, base + extra))
        for name in ['git', 'cargo', 'rustc', 'node', 'npm']:
            require(not shutil.which(name, path=block['Path']), 'unexpected dependency ' + name)
        return block

    def msi(arg, package):
        # Keep verbose MSI output in this disposable account. Extract only
        # action names and numeric error codes on failure.
        import re
        report = work / 'install.log'
        try:
            run(system / 'msiexec.exe', arg, package, '/qn', '/norestart', '/l*v', report,
                cwd=folder, env=clean())
        except RuntimeError:
            if report.exists():
                data = report.read_bytes().replace(b'\x00', b'').decode(errors='ignore')
                for action in re.findall(r'Action ended [\d:]+: (\w+)\. Return value 3', data):
                    log('MSI action ' + action)
                for code in set(re.findall(r'(?:Error |error |Note: 1: )(\d{3,5})', data)):
                    log('MSI code ' + code)
            raise

    def install():
        msi('/i', here / 'candidate.msi')
        binary = profile / 'bin/synod.exe'
        verify(binary)
        require(Path(shutil.which('synod.exe', path=clean()['Path']) or '').samefile(binary),
                'MSI did not register PATH')
        return binary

    if route == 'upgrade':
        msi('/i', here / 'preview.msi')
        exe = profile / 'bin/synod.exe'
        require(run(exe, '--version').endswith('0.1.0'), 'wrong previous MSI')
        log('PASS preview MSI installed')
        exercise(exe, install, data, work, log)
        saved = snapshot(profile)
        msi('/x', here / 'candidate.msi')
        require(snapshot(profile) == saved and not exe.exists(), 'uninstall changed data')
        log('PASS upgrade uninstall retained chat and review storage')
        return

    try:
        console.FreeConsole()
    except pywintypes.error:
        pass
    if route == 'msi':
        exe = install()
        try:
            require(launch('synod', exe, folder, clean()), 'native command blocked')
        finally:
            saved = snapshot(profile)
            msi('/x', here / 'candidate.msi')
            require(not exe.exists() and not shutil.which('synod.exe', path=fresh()['Path']),
                    'MSI launcher survived')
            require(snapshot(profile) == saved and fresh()['Path'] == previous, 'data or PATH changed')
            log('PASS MSI uninstall and PATH restoration')
    elif route == 'zip':
        portable = work / 'Portable folder with spaces'
        with zipfile.ZipFile(here / 'candidate.zip') as archive:
            archive.extractall(portable)
        require(launch(r'.\synod.exe', portable / 'synod.exe', portable, clean()), 'ZIP blocked')
    elif route == 'npm':
        npm = node.with_name('npm.cmd')
        def global_prefix():
            return Path(run(npm, 'prefix', '-g', env=fresh(), cwd=folder)).resolve()

        prefix = global_prefix()
        home = Path(env['USERPROFILE']).resolve()
        if not prefix.is_relative_to(home):
            log('Preinstalled Node has a non-user prefix. Setting a user npm prefix before install.')
            target = Path(env['APPDATA']) / 'npm'
            run(npm, 'config', 'set', 'prefix', str(target), '--location=user', env=fresh(), cwd=folder)
            prefix = global_prefix()
            require(prefix == target.resolve(), 'user npm prefix not effective')
        require(prefix.is_relative_to(home), 'not a per-user npm installation')
        # Provision the Node prerequisite for this disposable account before
        # installing Synod. Launch with Windows' actual fresh logon environment.
        import winreg
        with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, 'Environment', 0,
                            winreg.KEY_QUERY_VALUE | winreg.KEY_SET_VALUE) as key:
            try:
                old, kind = winreg.QueryValueEx(key, 'Path')
            except FileNotFoundError:
                old, kind = '', winreg.REG_EXPAND_SZ
            entries = [Path(x) for x in previous.split(';') if x]
            missing = [str(p) for p in (node.parent, prefix) if p not in entries]
            if missing:
                winreg.SetValueEx(key, 'Path', 0, kind, ';'.join([*missing, old]))
                log('Provisioned Node user PATH before install')
        require(prefix in [Path(p).resolve() for p in fresh()['Path'].split(';') if p],
                'Windows logon PATH lacks the Node global bin')
        require(not shutil.which('synod', path=fresh()['Path']), 'older launcher found')
        log('Node ' + run(node, '--version') + ' with global npm prefix ' + str(prefix))
        run(npm, 'install', '-g', '--offline', '--no-audit', '--no-fund', here / 'candidate.tgz',
            cwd=folder, env=clean())
        pkg = prefix / 'node_modules/@dhyairya1710/synod'
        exe = pkg / 'vendor/win32-x64/synod.exe'
        try:
            if not launch('synod', exe, folder, clean()):
                require(launch('synod.cmd', exe, folder, clean()), 'fallback failed')
            if not launch('synod', exe, folder, clean(), True):
                require(launch('synod.cmd', exe, folder, clean(), True), 'restricted fallback failed')
        finally:
            saved = snapshot(profile)
            run(npm, 'uninstall', '-g', '--offline', '@dhyairya1710/synod', cwd=folder, env=clean())
            require(not pkg.exists() and not list(prefix.glob('synod*')), 'npm files survived')
            require(snapshot(profile) == saved, 'npm removed data')
            log('PASS npm uninstall removed shims and package and kept data')
    else:
        raise ValueError('unknown route')
    require(not list(folder.iterdir()), 'launch polluted unrelated folder')


try:
    check()
except Exception as exc:
    # Never echo console contents, process command lines or browser errors.
    frames = [f'{Path(f.filename).name}:{f.lineno}' for f in traceback.extract_tb(exc.__traceback__)]
    log(f'FAIL {type(exc).__name__} {frames}')
    raise SystemExit(1)
log('PASS complete')
