"""專案本身的檢查：語法、編碼、換行格式（都是真的發生過的問題）。"""
import os
import py_compile
import warnings

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PY_FILES = ["web_amadeus.py", "stock.py", "stock_feed.py", "voice_server/sbv2_server.py"] + \
           [os.path.join("modules", f) for f in sorted(os.listdir(os.path.join(ROOT, "modules"))) if f.endswith(".py")]


@pytest.mark.parametrize("path", PY_FILES)
def test_python_compiles_without_warnings(path, tmp_path):
    with warnings.catch_warnings():
        warnings.simplefilter("error")          # 例如字串裡的 "\Q" 在新版 Python 會變成錯誤
        py_compile.compile(os.path.join(ROOT, path), cfile=str(tmp_path / "x.pyc"), doraise=True)


def test_requirements_is_ascii():
    # 繁體中文 Windows 的舊版 pip 會用 cp950 讀這個檔，出現中文就無法安裝
    with open(os.path.join(ROOT, "requirements.txt"), "rb") as f:
        f.read().decode("ascii")


@pytest.mark.parametrize("path", ["start_all.bat", "run_web_amadeus.bat", "voice_server/start_sbv2.bat"])
def test_bat_files_use_windows_line_endings(path):
    # 只有 LF 的 .bat 在 cmd 裡 goto 標籤可能失效；.gitattributes 會在 checkout 時轉成 CRLF
    with open(os.path.join(ROOT, path), "rb") as f:
        data = f.read()
    assert data.count(b"\n") == data.count(b"\r\n")


def test_secrets_are_ignored_by_git():
    with open(os.path.join(ROOT, ".gitignore"), encoding="utf-8") as f:
        rules = {line.strip() for line in f if line.strip() and not line.startswith("#")}
    for rule in (".env", "memory/", "_libs/", "model_assets/"):
        assert rule in rules, rule
    assert not any("#" in r for r in rules), "gitignore 不能在規則後面寫註解"
