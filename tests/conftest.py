"""測試共用設定。

每個測試都把程式複製到一個暫存資料夾再載入：
- 模擬「剛從 GitHub clone 下來」的乾淨狀態（沒有 .env、沒有 memory/）
- 不會讀到或改到你自己的 .env、記憶檔與登入密碼
- 不會真的連到 Gemini（用假的 google.genai 代替）
"""
import os
import shutil
import sys
import types
from unittest import mock

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP_FILES = ("web_amadeus.py", "modules", "templates", "static")
ENV_KEYS = ("AMADEUS_PASSWORD", "AMADEUS_HOST", "AMADEUS_PORT", "AMADEUS_DEBUG", "AMADEUS_STOCK_TOKEN",
            "AMADEUS_SECRET_KEY", "AMADEUS_MEMORY_DIR", "AMADEUS_MODEL", "CAPITAL_ID", "CAPITAL_PASSWORD")


def _purge_app_modules():
    for name in list(sys.modules):
        if name == "web_amadeus" or name == "modules" or name.startswith("modules."):
            del sys.modules[name]


@pytest.fixture
def fresh_copy(tmp_path, monkeypatch):
    """把程式複製到暫存資料夾，回傳那個資料夾。"""
    for name in APP_FILES:
        src, dst = os.path.join(ROOT, name), tmp_path / name
        if os.path.isdir(src):
            shutil.copytree(src, dst, ignore=shutil.ignore_patterns("__pycache__", "kurisu", "music"))
        else:
            shutil.copy2(src, dst)
    for key in ENV_KEYS:
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.chdir(tmp_path)
    monkeypatch.syspath_prepend(str(tmp_path))
    google = types.ModuleType("google")
    genai = mock.MagicMock()
    google.genai = genai
    for name, module in (("google", google), ("google.genai", genai), ("google.genai.types", genai.types)):
        monkeypatch.setitem(sys.modules, name, module)
    _purge_app_modules()
    yield tmp_path
    _purge_app_modules()


@pytest.fixture
def app_env(fresh_copy):
    """載入真正的 web_amadeus.app，回傳 (app, security 模組)。"""
    import web_amadeus
    import modules.security as security
    web_amadeus.app.testing = True
    return web_amadeus.app, security
