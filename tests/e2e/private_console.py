"""Launch a Windows browser server without exposing the one-use ticket in test output."""
import ctypes
import msvcrt
import os
import re
import signal
import subprocess as sp
import sys
import time
from contextlib import contextmanager

previous = set()
secret = re.compile(r'#bootstrap=|Bearer [A-Za-z0-9]+|fixture-key-only')

def private_console():
    if len(sys.argv) == 1:
        # A dedicated, non-visible console keeps the one-use link out of logs.
        info = sp.STARTUPINFO()
        info.dwFlags |= sp.STARTF_USESHOWWINDOW
        info.wShowWindow = sp.SW_HIDE
        result = sp.run([sys.executable, sys.argv[0], 'private'], timeout=900,
                        creationflags=sp.CREATE_NEW_CONSOLE, startupinfo=info,
                        stdout=sp.PIPE, stderr=sp.PIPE)
        print(result.stdout.decode(errors='replace'))
        sys.exit(result.returncode)


@contextmanager
def serve(binary, root, env, kill=False, grant=True, on_launch=None):
    output = os.open('CONOUT$', os.O_RDWR | os.O_BINARY)
    console = ctypes.c_void_p(msvcrt.get_osfhandle(output))
    args = ['--workspace', str(root)] if grant else []
    proc = sp.Popen([str(binary), 'ui', '--no-open', *args],
                    creationflags=sp.CREATE_NEW_PROCESS_GROUP, cwd=root, env=env,
                    stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=output)
    try:
        public = proc.stdout.readline().decode()
        assert not secret.search(public)
        origin = re.search(r'http://127\.0\.0\.1:\d+/', public).group()
        buf, count = ctypes.create_unicode_buffer(30000), ctypes.c_ulong()
        for _ in range(250):
            assert ctypes.windll.kernel32.ReadConsoleOutputCharacterW(
                console, buf, 29999, 0, ctypes.byref(count))
            tickets = re.findall(r'#bootstrap=([a-f0-9]{64})', buf.value)
            if tickets and tickets[-1] not in previous:
                break
            time.sleep(0.05)
        ticket = tickets[-1]
        assert ticket not in previous
        previous.add(ticket)
        if on_launch:
            on_launch(proc.pid)
        yield origin, origin + '#bootstrap=' + ticket
        if kill:
            proc.kill()
            proc.wait(timeout=15)
        else:
            proc.send_signal(signal.CTRL_BREAK_EVENT)
            assert proc.wait(timeout=15) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait()
        os.close(output)
