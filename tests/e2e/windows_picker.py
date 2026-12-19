"""Opt-in Windows test. Only select a disposable folder in our Synod child dialog."""
import ctypes
from ctypes import wintypes
import subprocess as sp
import time

user = ctypes.windll.user32
callback = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)


def window_class(hwnd):
    name = ctypes.create_unicode_buffer(80)
    user.GetClassNameW(hwnd, name, len(name))
    return name.value


def find_chooser(expected_pid):
    found = set()

    @callback
    def window(hwnd, _):
        pid = wintypes.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value != expected_pid or window_class(hwnd) != '#32770':
            return True

        @callback
        def child(handle, _):
            label = ctypes.create_unicode_buffer(320)
            user.SendMessageW(handle, 0xD, len(label), label)  # WM_GETTEXT
            if label.value.startswith('Allow Synod to read this trusted project'):
                found.add(hwnd)
            return True
        user.EnumChildWindows(hwnd, child, 0)
        return True

    user.EnumWindows(window, 0)
    return found


def choose_project(page, server_pid, root):
    command = (f"(Get-CimInstance Win32_Process -Filter 'ParentProcessId={server_pid}' "
               "| Where-Object Name -eq powershell.exe).ProcessId")
    pid = int(sp.check_output(['powershell.exe', '-NoProfile', '-Command', command],
                              creationflags=sp.CREATE_NO_WINDOW).strip())
    for _ in range(80):
        handles = find_chooser(pid)
        if handles:
            break
        time.sleep(.1)
    assert len(handles) == 1
    hwnd = handles.pop()
    edits = []

    @callback
    def control(handle, _):
        if window_class(handle) == 'Edit':
            edits.append(handle)
        return True

    user.EnumChildWindows(hwnd, control, 0)
    assert len(edits) == 1
    user.SendMessageW(edits[0], 0xC, 0, ctypes.c_wchar_p(str(root)))  # WM_SETTEXT
    time.sleep(1)
    user.SendMessageW(user.GetDlgItem(hwnd, 1), 0xF5, 0, 0)  # BM_CLICK, IDOK
    page.get_by_label('Coding agent', exact=True).wait_for(timeout=20000)
    assert page.evaluate("window.synodWeb.workspace.info().then(r=>r.name)") == root.name
