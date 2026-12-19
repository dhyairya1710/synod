"""Opt-in Windows desktop acceptance check. Requires pywin32 and psutil.

Run on a test account after closing the install terminal. This uses the real user
profile and default browser. It never navigates the browser or sends a prompt.
"""
import argparse
from contextlib import contextmanager
from pathlib import Path
import re
import socket
import subprocess as sp
import tempfile
import time

import psutil
import pywintypes
import win32api as api
import win32console as console
import win32file
import win32profile
import win32security


def user_environment():
    # Ask Windows for a fresh logon environment. Never inherit the build shell's PATH.
    rights = win32security.TOKEN_QUERY | win32security.TOKEN_DUPLICATE
    token = win32security.OpenProcessToken(api.GetCurrentProcess(), rights)
    try:
        return win32profile.CreateEnvironmentBlock(token, False)
    finally:
        token.Close()


def console_buffer(name):
    handle = win32file.CreateFile(name, win32file.GENERIC_READ | win32file.GENERIC_WRITE,
                                  win32file.FILE_SHARE_READ | win32file.FILE_SHARE_WRITE,
                                  None, win32file.OPEN_EXISTING, 0, None)
    return console.PyConsoleScreenBufferType(handle.Detach())


def type_line(handle, line):
    keys = []
    for char in line + '\r':
        vk = api.VkKeyScan(char)
        for down in (True, False):
            key = console.PyINPUT_RECORDType(console.KEY_EVENT)
            key.KeyDown = down
            key.RepeatCount = 1
            key.VirtualKeyCode = vk & 255
            key.VirtualScanCode = api.MapVirtualKey(key.VirtualKeyCode, 0)
            key.Char = char
            key.ControlKeyState = 0x10 if vk & 256 else 0  # SHIFT_PRESSED
            keys.append(key)
    handle.WriteConsoleInput(keys)


def screen(handle):
    info = handle.GetConsoleScreenBufferInfo()
    width = info['Size'].X
    size = width * (info['CursorPosition'].Y + 1)
    buf = handle.ReadConsoleOutputCharacter(size, console.PyCOORDType(0, 0))
    return '\n'.join(buf[i:i+width].rstrip() for i in range(0, size, width)).rstrip()


def wait_for(handle, pattern, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        text = screen(handle)
        if '#bootstrap' in text or 'Browser launch failed' in text:
            raise RuntimeError('Browser handoff failed')
        if 'PSSecurityException' in text or 'CommandNotFoundException' in text:
            raise RuntimeError('PowerShell blocked or could not resolve the bare command')
        match = re.search(pattern, text)
        if match:
            return match
        time.sleep(0.1)
    raise TimeoutError(pattern)


@contextmanager
def powershell(cwd, restricted, environment=None):
    command = ['powershell.exe']
    if restricted:
        command += ['-ExecutionPolicy', 'Restricted']
    hidden = sp.STARTUPINFO()
    hidden.dwFlags |= sp.STARTF_USESHOWWINDOW
    hidden.wShowWindow = sp.SW_HIDE
    proc = sp.Popen(command, cwd=cwd, env=environment or user_environment(),
                    creationflags=sp.CREATE_NEW_CONSOLE, startupinfo=hidden)
    try:
        # The shell gets its own console. Never send input or Ctrl+C to a user's window.
        for _ in range(100):
            try:
                console.AttachConsole(proc.pid)
                break
            except pywintypes.error:
                if proc.poll() is not None:
                    raise
                time.sleep(0.05)
        else:
            raise RuntimeError('Unable to attach to the fresh PowerShell console')
        # A NULL handler would disable Ctrl+C in subsequently spawned shells, too.
        def ignore_test_signal(event):
            return event == 0

        api.SetConsoleCtrlHandler(ignore_test_signal, True)
        reader = console_buffer('CONOUT$')
        writer = console_buffer('CONIN$')
        try:
            yield reader, writer
            type_line(writer, 'exit')
            proc.wait(timeout=12)
        finally:
            api.SetConsoleCtrlHandler(ignore_test_signal, False)
            writer.Close()
            reader.Close()
            console.FreeConsole()
    finally:
        if proc.poll() is None:
            # Bound failure cleanup to children of this private test shell.
            for child in psutil.Process(proc.pid).children(recursive=True):
                try:
                    if child.name().lower() in ('node.exe', 'synod.exe'):
                        child.terminate()
                        child.wait(timeout=5)
                except psutil.NoSuchProcess:
                    pass
            proc.kill()
            proc.wait()


def check_browser(port):
    # No test HTTP client, browser navigation or private link. The embedded UI
    # must consume its launch ticket and request history before this exact
    # console's server opens the conversation database. Only check file names.
    history = Path(user_environment()['LOCALAPPDATA']) / 'synod/chat-v1/conversations.sqlite3'
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        for pid in console.GetConsoleProcessList():
            try:
                server = psutil.Process(pid)
                if server.name().lower() != 'synod.exe':
                    continue
                if not any(c.status == psutil.CONN_LISTEN and c.laddr == ('127.0.0.1', port)
                           for c in server.net_connections(kind='tcp4')):
                    continue
                if any(Path(f.path) == history for f in server.open_files()):
                    return server
            except psutil.NoSuchProcess:
                pass
        time.sleep(0.3)
    raise RuntimeError('No authenticated browser history request at the new listener')


def check(cwd, expected, restricted):
    with powershell(cwd, restricted) as (reader, writer):
        prompt = re.escape(f'PS {cwd}>')
        wait_for(reader, prompt + '$')
        print(f'PS {cwd}> synod', flush=True)
        type_line(writer, 'synod')
        try:
            port = int(wait_for(reader, r'Synod listening on http://127\.0\.0\.1:(\d+)/')[1])
            print(f'Server listening on {port}', flush=True)
            server = check_browser(port)
            executable = Path(server.exe())
            with socket.create_connection(('127.0.0.1', port), timeout=3):
                print(f'PASS server and authenticated default browser on port {port}', flush=True)
        finally:
            console.GenerateConsoleCtrlEvent(0, 0)
        wait_for(reader, r'(?s)Ctrl\+C to stop.*' + prompt + '$')
        server.wait(timeout=5)
        with socket.socket() as sock:
            sock.settimeout(4)
            if sock.connect_ex(('127.0.0.1', port)) != 10061:  # WSAECONNREFUSED
                raise RuntimeError('Expected connection refused after Ctrl+C')
        print('PASS Ctrl+C returned to PowerShell and closed the listener', flush=True)
        type_line(writer, 'synod --help')
        wait_for(reader, r'(?s)Usage: synod.*Commands:.*' + prompt + '$')
        type_line(writer, '$LASTEXITCODE; $PSVersionTable.PSVersion.ToString(); Get-ExecutionPolicy')
        info = wait_for(reader, r'\n0\n(5\.1\.[\d.]+)\n(\w+)\n' + prompt + '$')
        if restricted and info[2] != 'Restricted':
            raise RuntimeError('Restricted policy was not effective')
        type_line(writer, '(Get-Command synod).Source')
        source = wait_for(reader, r'\n([A-Za-z]:\\[^\n]+\\synod\.\w+)\n' + prompt + '$')[1]
        launcher = Path(source)
        binary = (launcher if expected == 'synod.exe' else
                  launcher.parent / 'node_modules/@dhyairya1710/synod/vendor/win32-x64/synod.exe')
        if launcher.name.lower() != expected or not binary.samefile(executable):
            raise RuntimeError(f'Unexpected launcher or server: {source}')
        print(f'PASS synod --help (exit 0), Windows PowerShell {info[1]}, {info[2]}, {source}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('install', choices=['npm', 'msi'])
    parser.add_argument('--restricted', action='store_true')
    args = parser.parse_args()
    try:
        console.FreeConsole()
    except pywintypes.error:
        pass
    launcher = 'synod.exe' if args.install == 'msi' else 'synod.ps1'
    check(Path.home(), launcher, args.restricted)
    with tempfile.TemporaryDirectory(prefix='Synod launch ') as other:
        check(Path(other), launcher, args.restricted)
        if any(Path(other).iterdir()):
            raise RuntimeError('Launching created files in the working directory')
