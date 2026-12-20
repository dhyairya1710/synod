"""Windows opt-in. Only touch a uniquely titled dialog in this test's own host."""
import ctypes
from ctypes import wintypes
import time

user = ctypes.windll.user32
callback = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
PRIMARY = 'Synod - Choose trusted project'
MANUAL = 'Synod - Confirm trusted project'


def find_chooser(expected_pid, title=PRIMARY):
    found = []

    @callback
    def window(hwnd, _):
        pid = wintypes.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value == expected_pid and user.IsWindowVisible(hwnd):
            name = ctypes.create_unicode_buffer(256)
            user.GetWindowTextW(hwnd, name, len(name))
            if name.value == title:
                found.append(hwnd)
        return True

    user.EnumWindows(window, 0)
    assert len(found) < 2, 'duplicate picker'
    return found


def dialog(pid, title=PRIMARY, previous=None):
    until = time.monotonic() + 25
    while time.monotonic() < until:
        handles = find_chooser(pid, title)
        if handles and handles[0] != previous:
            return handles[0]
        time.sleep(.1)
    raise TimeoutError('No host-owned chooser')


def enter_folder(hwnd, root):
    edits = []

    @callback
    def control(handle, _):
        name = ctypes.create_unicode_buffer(80)
        user.GetClassNameW(handle, name, len(name))
        if name.value == 'Edit' and user.IsWindowVisible(handle):
            edits.append(handle)
        return True

    time.sleep(.45)
    user.EnumChildWindows(hwnd, control, 0)
    assert len(edits) == 1, 'unexpected folder input controls'
    assert user.SendMessageW(edits[0], 0xC, 0, ctypes.c_wchar_p(str(root)))
    time.sleep(.65)
    ok = user.GetDlgItem(hwnd, 1)
    assert ok and user.PostMessageW(ok, 0xF5, 0, 0)


def choose_project(page, server_pid, root):
    enter_folder(dialog(server_pid), root)
    page.get_by_label('Coding agent', exact=True).wait_for(timeout=25000)
    assert page.evaluate("window.synodWeb.workspace.info().then(r=>r.name)") == root.name
