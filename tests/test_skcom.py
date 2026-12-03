"""群益 SKCOM 登入流程：用模擬的群益元件測試（不需要 Windows 或群益帳號）。

模擬元件依照群益文件的規則：同一個程式登入成功後再呼叫登入、或失敗後 5 秒內重試，都會回傳 1129。
"""
import ctypes
import os
import sys
import time
import types
from unittest import mock

import pytest

ID = "A123456789"


class FakeServer:
    def __init__(self):
        self.logged_in = None
        self.last_fail = -99.0
        self.calls = 0

    def login(self, uid, pwd):
        self.calls += 1
        now = time.time()
        if self.logged_in is not None or now - self.last_fail < 5:
            self.last_fail = now
            return 1129
        if pwd != "right":
            self.last_fail = now
            return 101
        self.logged_in = uid
        return 0


@pytest.fixture
def skcom(fresh_copy, monkeypatch):
    server = FakeServer()

    class Center:
        def SKCenterLib_SetAuthority(self, n):
            pass

        def SKCenterLib_Login(self, uid, pwd):
            return server.login(uid, pwd)

        def SKCenterLib_GetReturnCodeMessage(self, code):
            return {0: "SK_SUCCESS", 101: "SK_ERROR_PASSWORD", 1129: "SK_ERROR_LOGIN_FAIL_IN_PROCESSING"}.get(int(code), str(code))

    class Quote:
        def SKQuoteLib_EnterMonitorLONG(self):
            return 0

        def SKQuoteLib_LeaveMonitor(self):
            return 0

    windll = mock.MagicMock()
    windll.user32.PeekMessageW.return_value = 0
    monkeypatch.setattr(ctypes, "windll", windll, raising=False)
    monkeypatch.setattr(ctypes, "WinDLL", mock.MagicMock(), raising=False)
    wintypes = types.ModuleType("ctypes.wintypes")
    wintypes.MSG = lambda: ctypes.c_int(0)
    monkeypatch.setattr(ctypes, "wintypes", wintypes, raising=False)
    client = mock.MagicMock()
    client.CreateObject.side_effect = lambda cls, interface=None: {"SKCenterLib": Center(), "SKQuoteLib": Quote()}.get(cls, mock.MagicMock())
    comtypes = types.ModuleType("comtypes")
    gen = types.ModuleType("comtypes.gen")
    sklib = types.ModuleType("comtypes.gen.SKCOMLib")
    for n in ("SKCenterLib", "ISKCenterLib", "SKQuoteLib", "ISKQuoteLib", "SKReplyLib", "ISKReplyLib"):
        setattr(sklib, n, n)
    comtypes.client, comtypes.gen, gen.SKCOMLib = client, gen, sklib
    for name, module in (("ctypes.wintypes", wintypes), ("pythoncom", mock.MagicMock()), ("comtypes", comtypes),
                         ("comtypes.client", client), ("comtypes.gen", gen), ("comtypes.gen.SKCOMLib", sklib)):
        monkeypatch.setitem(sys.modules, name, module)
    monkeypatch.setattr(os, "add_dll_directory", lambda p: None, raising=False)

    import modules.skcom as m
    monkeypatch.setattr(m, "_find_com_skcom_dll", lambda: "SKCOM.dll")
    monkeypatch.setattr(m, "_skcom_dll_directories", lambda p: [])
    yield m, server
    m.skcom_logout()
    _wait_disconnected(m)


def _wait_disconnected(m):
    for _ in range(100):
        if not m.SK_STATE["connected"] and (m._sk_thread is None or not m._sk_thread.is_alive()):
            return
        time.sleep(0.05)


def test_login(skcom):
    m, server = skcom
    ok, err = m.skcom_login(ID, "right")
    assert ok, err
    assert m.SK_STATE["connected"]


def test_relogin_after_disconnect_does_not_call_login_again(skcom):
    # 修正前：中斷後再登入會再呼叫一次群益登入，被元件拒絕（1129）
    m, server = skcom
    assert m.skcom_login(ID, "right")[0]
    m.skcom_logout()
    _wait_disconnected(m)
    calls = server.calls
    ok, err = m.skcom_login(ID, "right")
    assert ok, err
    assert server.calls == calls


def test_switching_account_explains_restart(skcom):
    m, _ = skcom
    assert m.skcom_login(ID, "right")[0]
    m.skcom_logout()
    _wait_disconnected(m)
    ok, err = m.skcom_login("B223456789", "right")
    assert not ok and "只能登入一個帳號" in err


def test_retry_automatically_after_1129(skcom):
    m, _ = skcom
    ok, err = m.skcom_login(ID, "wrong")
    assert not ok and "101" in err
    _wait_disconnected(m)
    start = time.time()
    ok, err = m.skcom_login(ID, "right")          # 馬上重試：第一次 1129，等 5 秒後自動再試
    assert ok, err
    assert time.time() - start >= 5
