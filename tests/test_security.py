"""安全性測試：網站可能透過 ngrok 公開在網路上，所以預設就要安全。"""
import hashlib
import importlib
import re

LOCAL = {"REMOTE_ADDR": "127.0.0.1"}
NGROK = dict(environ_base=LOCAL, headers={"X-Forwarded-For": "203.0.113.7", "Host": "demo.ngrok-free.app"})
LAN = dict(environ_base={"REMOTE_ADDR": "192.168.1.50"})
NGROK_ORIGIN = {"Origin": "https://demo.ngrok-free.app"}
SELF_AUTH = {("/api/stock/tick", "POST"), ("/api/stock/bars", "POST")}   # 這兩個入口用 X-Stock-Token 驗證


def _login(client, password, headers=None):
    h = {**NGROK["headers"], **NGROK_ORIGIN, **(headers or {})}
    return client.post("/login", data={"password": password}, environ_base=LOCAL, headers=h)


def test_first_run_generates_password(app_env, capsys):
    _, sec = app_env
    assert sec.PASSWORD_SOURCE == "new"
    assert re.fullmatch(r"([a-z2-9]{4}-){3}[a-z2-9]{4}", sec.PASSWORD)
    assert open("memory/.remote_password", encoding="utf-8").read().strip() == sec.PASSWORD
    sec.startup_report()
    assert sec.PASSWORD in capsys.readouterr().out


def test_safe_defaults(app_env):
    _, sec = app_env
    assert sec.HOST == "127.0.0.1"
    assert sec.DEBUG is False


def test_every_route_blocked_for_outsiders(app_env):
    app, _ = app_env
    client = app.test_client()
    checked = 0
    for rule in app.url_map.iter_rules():
        if rule.endpoint == "static" or rule.rule in ("/login", "/logout"):
            continue
        url = re.sub(r"<[^>]+>", "x", rule.rule)
        for method in sorted(rule.methods - {"HEAD", "OPTIONS"}):
            for who, kw in (("ngrok", NGROK), ("LAN", LAN)):
                status = client.open(url, method=method, json={}, **kw).status_code
                expected = (403,) if (rule.rule, method) in SELF_AUTH else (401, 302)
                assert status in expected, f"{who} {method} {url} → {status}"
                checked += 1
    assert checked >= 40


def test_static_files_need_login(app_env):
    app, _ = app_env
    assert app.test_client().get("/static/web/js/01-core.js", **NGROK).status_code == 302


def test_local_user_needs_no_password(app_env):
    app, _ = app_env
    client = app.test_client()
    assert client.get("/", environ_base=LOCAL).status_code == 200
    assert client.get("/api/memory", environ_base=LOCAL).status_code == 200


def test_login_flow_and_logout(app_env):
    app, sec = app_env
    client = app.test_client()
    assert client.post("/api/chat", json={}, **NGROK).status_code == 401
    assert _login(client, "wrong").status_code == 401
    assert _login(client, sec.PASSWORD).status_code == 302
    assert client.get("/", **NGROK).status_code == 200
    assert client.get("/api/music", **NGROK).status_code == 200
    client.get("/logout", **NGROK)
    assert client.get("/", **NGROK).status_code == 302


def test_cross_site_request_blocked(app_env):
    app, sec = app_env
    client = app.test_client()
    evil = {"Origin": "https://evil.example"}
    assert client.post("/api/memory/reset", json={"confirm": "忘記"}, environ_base=LOCAL, headers=evil).status_code == 403
    assert _login(client, sec.PASSWORD, headers=evil).status_code == 403


def test_dns_rebinding_blocked(app_env):
    app, _ = app_env
    client = app.test_client()
    r = client.get("/api/memory/export", environ_base=LOCAL, headers={"Host": "evil.example:5000"})
    assert r.status_code == 401


def test_open_redirect_blocked(app_env):
    app, sec = app_env
    client = app.test_client()
    h = dict(NGROK["headers"], **NGROK_ORIGIN)
    r = client.post("/login?next=//evil.example", data={"password": sec.PASSWORD}, environ_base=LOCAL, headers=h)
    assert r.status_code == 302 and r.headers["Location"] == "/"


def test_upload_size_limit(app_env):
    app, _ = app_env
    r = app.test_client().post("/api/stt", data=b"0" * (33 * 1024 * 1024), environ_base=LOCAL)
    assert r.status_code == 413


def test_security_headers(app_env):
    app, _ = app_env
    h = app.test_client().get("/", environ_base=LOCAL).headers
    assert h["X-Frame-Options"] == "SAMEORIGIN"
    assert h["X-Content-Type-Options"] == "nosniff"


def test_bruteforce_lockout(app_env, monkeypatch):
    app, sec = app_env
    monkeypatch.setattr(sec.time, "sleep", lambda s: None)      # 正式版每次失敗會等 1 秒，測試時略過
    client = app.test_client()
    attacker = {"X-Forwarded-For": "198.51.100.9"}
    for _ in range(5):
        assert _login(client, "guess", headers=attacker).status_code == 401
    assert _login(client, sec.PASSWORD, headers=attacker).status_code == 429   # 猜對了也一樣被鎖


def test_password_persists_and_env_override(app_env, monkeypatch):
    _, sec = app_env
    first = sec.PASSWORD
    sec = importlib.reload(sec)
    assert sec.PASSWORD == first and sec.PASSWORD_SOURCE == "file"
    monkeypatch.setenv("AMADEUS_PASSWORD", "my-own-password-123")
    sec = importlib.reload(sec)
    assert sec.PASSWORD_SOURCE == "env"
    old_tag = hashlib.sha256(("amadeus-login:" + first).encode()).hexdigest()[:24]
    assert sec._auth_tag() != old_tag                             # 換密碼後舊的登入失效


def test_debug_refused_when_exposed(app_env, monkeypatch):
    _, sec = app_env
    monkeypatch.setenv("AMADEUS_DEBUG", "1")
    monkeypatch.setenv("AMADEUS_HOST", "0.0.0.0")
    assert importlib.reload(sec).DEBUG is False
    monkeypatch.setenv("AMADEUS_HOST", "127.0.0.1")
    assert importlib.reload(sec).DEBUG is True
