"""設定檔 .env 的讀取。"""


def test_dotenv_parsing(fresh_copy, monkeypatch):
    from modules.config import _load_dotenv
    keys = ("A1", "A2", "A3", "A4", "A5", "A6", "A7")
    for k in keys:
        monkeypatch.delenv(k, raising=False)
    (fresh_copy / ".env.test").write_text(
        "A1=127.0.0.1   # 說明\nA2=\"a # b\"\nA3=pass#word\nA4=C:\\x y\\Style-Bert-VITS2\n"
        "A5=   # only comment\n# A6=no\nA7=key\t# tab\n", encoding="utf-8")
    _load_dotenv(str(fresh_copy / ".env.test"))
    import os
    got = {k: os.environ.get(k) for k in keys}
    assert got == {"A1": "127.0.0.1", "A2": "a # b", "A3": "pass#word", "A4": "C:\\x y\\Style-Bert-VITS2",
                   "A5": "", "A6": None, "A7": "key"}


def test_existing_env_not_overwritten(fresh_copy, monkeypatch):
    from modules.config import _load_dotenv
    monkeypatch.setenv("B1", "from-system")
    (fresh_copy / ".env.test").write_text("B1=from-file\n", encoding="utf-8")
    _load_dotenv(str(fresh_copy / ".env.test"))
    import os
    assert os.environ["B1"] == "from-system"
