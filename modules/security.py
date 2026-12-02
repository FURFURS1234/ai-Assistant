"""安全設定：誰可以連進來、遠端登入密碼、防止其他網站偷偷呼叫這裡的 API。

規則很簡單：
  - 在這台電腦上用 http://127.0.0.1:5000 或 http://localhost:5000 開：不用密碼。
  - 其他情況（ngrok 等網址通道、手機、同一個 Wi-Fi 的其他電腦）：都要先輸入密碼。
    密碼寫在 .env 的 AMADEUS_PASSWORD；沒寫的話，第一次啟動會自動產生一組，
    存在 memory/.remote_password（不會上傳到 GitHub），並在啟動時印在終端機上。
  - 報價程式（stock_feed.py）送報價的兩個入口有自己的 token 檢查（AMADEUS_STOCK_TOKEN），不需要登入。

可在 .env 設定：
  AMADEUS_PASSWORD   遠端登入密碼（建議 12 個字以上；不設就自動產生）
  AMADEUS_HOST       伺服器聽哪個位址。預設 127.0.0.1（只有這台電腦和 ngrok 連得到）；
                     要讓同一個 Wi-Fi 的手機直接連，改成 0.0.0.0
  AMADEUS_PORT       預設 5000
  AMADEUS_DEBUG      1＝開 Flask 除錯頁（只在 AMADEUS_HOST 是本機時才會生效）
"""
import hashlib
import hmac
import os
import secrets
import threading
import time
from datetime import timedelta
from urllib.parse import urlsplit, quote

from flask import request, session, redirect, jsonify, Response

from .config import BASE_DIR

HOST = (os.environ.get("AMADEUS_HOST") or "127.0.0.1").strip()
PORT = int(os.environ.get("AMADEUS_PORT") or 5000)
PRIVATE_DIR = os.path.join(BASE_DIR, "memory")          # memory/ 已寫進 .gitignore
PASSWORD_FILE = os.path.join(PRIVATE_DIR, ".remote_password")


def _load_or_create_password():
    """回傳 (密碼, 來源)。.env 有寫就用 .env；否則用（或第一次產生）memory/.remote_password。"""
    pw = os.environ.get("AMADEUS_PASSWORD", "")
    if pw:
        return pw, "env"
    try:
        with open(PASSWORD_FILE, encoding="utf-8") as f:
            pw = f.read().strip()
        if pw:
            return pw, "file"
    except OSError:
        pass
    # 好讀好打的隨機密碼（手機上也方便輸入）：去掉容易看錯的 0/O、1/l/I
    alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
    pw = "-".join("".join(secrets.choice(alphabet) for _ in range(4)) for _ in range(4))
    try:
        os.makedirs(PRIVATE_DIR, exist_ok=True)
        with open(PASSWORD_FILE, "w", encoding="utf-8") as f:
            f.write(pw)
        return pw, "new"
    except OSError:
        return pw, "temp"        # 寫不進去：這次啟動有效，下次會換一組


PASSWORD, PASSWORD_SOURCE = _load_or_create_password()
_DEBUG_WANTED = os.environ.get("AMADEUS_DEBUG", "").strip().lower() in ("1", "true", "yes", "on")

LOOPBACK_ADDRS = {"127.0.0.1", "::1"}
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "[::1]"}
# 經過 ngrok、cloudflared、反向代理的請求會帶這些標頭：雖然來源是 127.0.0.1，其實是外部的人
PROXY_HEADERS = ("X-Forwarded-For", "X-Forwarded-Host", "X-Real-IP", "Forwarded", "Cf-Connecting-Ip", "Ngrok-Trace-Id")
NO_LOGIN_PATHS = {"/login", "/logout"}
SELF_AUTH = {("/api/stock/tick", "POST"), ("/api/stock/bars", "POST")}   # 這兩個入口自己檢查 X-Stock-Token
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}

HOST_IS_LOCAL = HOST in ("127.0.0.1", "localhost", "::1")
DEBUG = _DEBUG_WANTED and HOST_IS_LOCAL     # 除錯頁可以執行程式碼，絕對不能讓外部碰到

# 登入失敗限制：同一個來源 10 分鐘內錯 5 次、或全部加起來錯 30 次，就暫停 10 分鐘
_FAIL_WINDOW, _FAIL_PER_KEY, _FAIL_TOTAL = 600, 5, 30
_fails = {}
_fail_lock = threading.Lock()


def _hostname(netloc):
    h = (netloc or "").strip().lower()
    if h.startswith("["):
        return h[: h.find("]") + 1] if "]" in h else h
    return h.rsplit(":", 1)[0] if h.count(":") == 1 else h


def is_local_request():
    """是不是坐在這台電腦前面、用 localhost 開的網頁。"""
    if request.remote_addr not in LOOPBACK_ADDRS:
        return False
    if any(request.headers.get(h) for h in PROXY_HEADERS):
        return False
    # 檢查網址列的主機名稱，可以擋掉「DNS 重新綁定」這種讓惡意網站假裝成 localhost 的手法
    return _hostname(request.host) in LOOPBACK_HOSTS


def _client_key():
    fwd = (request.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
    return fwd or request.remote_addr or "?"


def _locked(key):
    now = time.time()
    with _fail_lock:
        for k in list(_fails):
            _fails[k] = [t for t in _fails[k] if now - t < _FAIL_WINDOW]
            if not _fails[k]:
                del _fails[k]
        total = sum(len(v) for v in _fails.values())
        return len(_fails.get(key, [])) >= _FAIL_PER_KEY or total >= _FAIL_TOTAL


def _record_fail(key):
    with _fail_lock:
        _fails.setdefault(key, []).append(time.time())


def _same_origin():
    """修改資料的請求如果是從別的網站發出來的（瀏覽器會帶 Origin），就拒絕。"""
    origin = request.headers.get("Origin")
    if not origin:
        return True     # 不是瀏覽器跨站送來的（例如 stock_feed.py）
    o = urlsplit(origin).netloc.lower()
    allowed = {request.host.lower()}
    fh = request.headers.get("X-Forwarded-Host")
    if fh:
        allowed.add(fh.split(",")[0].strip().lower())
    return o in allowed


def _safe_next(target):
    return target if target and target.startswith("/") and not target.startswith("//") and "\\" not in target else "/"


def _secret_key():
    key = os.environ.get("AMADEUS_SECRET_KEY", "").strip()
    if key:
        return key
    path = os.path.join(PRIVATE_DIR, ".secret_key")   # memory/ 不會上傳到 GitHub
    try:
        with open(path, encoding="utf-8") as f:
            key = f.read().strip()
    except OSError:
        key = ""
    if len(key) < 32:
        key = secrets.token_hex(32)
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                f.write(key)
        except OSError:
            pass        # 寫不進去就用這次產生的（重開後要重新登入而已）
    return key


LOGIN_PAGE = """<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Amadeus 登入</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0d1117;color:#e6edf3;font-family:system-ui,"Microsoft JhengHei",sans-serif}
form{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:28px;width:min(320px,86vw)}
h1{font-size:20px;margin:0 0 16px}input{width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid #30363d;background:#0d1117;color:#e6edf3;font-size:16px}
button{margin-top:14px;width:100%;padding:10px;border:0;border-radius:8px;background:#b62324;color:#fff;font-size:16px;cursor:pointer}
p{font-size:14px;line-height:1.6;color:#f0883e;margin:12px 0 0}
</style></head><body><form method="post">
<h1>Amadeus</h1>{body}</form></body></html>"""


def _login_page(msg="", status=200):
    body = ('<input type="password" name="password" placeholder="密碼" autofocus autocomplete="current-password">'
            '<button type="submit">登入</button>'
            '<small style="display:block;margin-top:12px;color:#8b949e;line-height:1.6">密碼在主機啟動時的終端機訊息裡，'
            '或主機的 .env（AMADEUS_PASSWORD）、memory/.remote_password。</small>')
    if msg:
        body += f"<p>{msg}</p>"
    return Response(LOGIN_PAGE.replace("{body}", body), status=status, mimetype="text/html")


def _auth_tag():
    """登入狀態跟密碼綁在一起：換了密碼，之前登入過的裝置都要重新登入。"""
    return hashlib.sha256(("amadeus-login:" + PASSWORD).encode("utf-8")).hexdigest()[:24]


def init_security(app):
    app.secret_key = _secret_key()
    app.config.update(
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        PERMANENT_SESSION_LIFETIME=timedelta(days=30),
        MAX_CONTENT_LENGTH=32 * 1024 * 1024,     # 單次上傳最大 32MB（聊天附圖、錄音）
    )

    @app.before_request
    def _guard():
        if request.method not in SAFE_METHODS and not _same_origin():
            return jsonify({"error": "拒絕來自其他網站的請求"}), 403
        if (request.path, request.method) in SELF_AUTH or request.path in NO_LOGIN_PATHS:
            return None
        if is_local_request():
            return None
        if session.get("amadeus_auth") == _auth_tag():
            return None
        if request.path.startswith("/api/"):
            return jsonify({"error": "需要登入"}), 401
        return redirect("/login?next=" + quote(request.full_path.rstrip("?")))

    @app.after_request
    def _headers(resp):
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("X-Frame-Options", "SAMEORIGIN")                     # 不讓別的網站把這個頁面包進去
        resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")  # YouTube 內嵌需要 Referer，不能設得更嚴
        return resp

    @app.route("/login", methods=["GET", "POST"])
    def login():
        nxt = _safe_next(request.args.get("next"))
        if is_local_request() or session.get("amadeus_auth") == _auth_tag():
            return redirect(nxt)
        if request.method == "GET":
            return _login_page()
        key = _client_key()
        if _locked(key):
            return _login_page("密碼錯太多次了，請 10 分鐘後再試。", 429)
        given = request.form.get("password", "")
        if hmac.compare_digest(given.encode("utf-8"), PASSWORD.encode("utf-8")):
            session.clear()
            session["amadeus_auth"] = _auth_tag()
            session.permanent = True
            print(f"[安全] 遠端登入成功（{key}）")
            return redirect(nxt)
        _record_fail(key)
        print(f"[安全] 遠端登入失敗（{key}）")
        time.sleep(1)
        return _login_page("密碼不對。", 401)

    @app.route("/logout")
    def logout():
        session.clear()
        return redirect("/login")


def startup_report():
    """啟動時在終端機印出目前的安全狀態。"""
    print(f"[安全] 伺服器位址 {HOST}:{PORT}" + ("（只有這台電腦和 ngrok 通道連得到）" if HOST_IS_LOCAL else "（區域網路的其他裝置也連得到）"))
    if PASSWORD_SOURCE == "env":
        if len(PASSWORD) < 10:
            print("[安全] 提醒：AMADEUS_PASSWORD 太短了，網址公開在網路上時建議 12 個字以上。")
        print("[安全] 從其他裝置或 ngrok 連線，需要輸入 .env 裡的 AMADEUS_PASSWORD。")
    else:
        note = {"new": "（第一次啟動，已自動產生並存在 memory/.remote_password）",
                "file": "（存在 memory/.remote_password；想自己決定就在 .env 寫 AMADEUS_PASSWORD）",
                "temp": "（無法寫入 memory 資料夾，這組只有這次啟動有效）"}[PASSWORD_SOURCE]
        print(f"[安全] 從手機或 ngrok 連線的登入密碼：{PASSWORD} {note}")
    if _DEBUG_WANTED and not DEBUG:
        print("[安全] AMADEUS_DEBUG 已忽略：伺服器對外開放時不能開除錯頁（它能在你的電腦上執行程式碼）。")
