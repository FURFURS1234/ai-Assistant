"""一起看盤：報價、K 線、到價通知，以及 /api/stock/* 路由。"""
import os
import re
import time
import threading
import json
import math
from collections import deque
from datetime import datetime, timedelta, timezone

from flask import request, jsonify, Blueprint

from .memory import MEM_DIR, ask_gemini
from .reply import parse_reply, response_text
from .utils import clean_text

bp = Blueprint("stock_watch", __name__)


# ================= 一起看盤 =================
# 支援內建群益 SKCOM 直接連線（於網頁面板登入或設定環境變數 CAPITAL_ID / CAPITAL_PASSWORD），
# 也保留 /api/stock/tick 供外部程式（如 stock_feed.py --source sim）送入報價。
# 想調整行為，改下面這些數字即可。
STOCK_FILE = os.path.join(MEM_DIR, "stocks.json")
STOCK_TOKEN = os.environ.get("AMADEUS_STOCK_TOKEN", "")   # 有設定的話，外部報價來源必須帶 X-Stock-Token；用網址隧道對外開放時請務必設定
STOCK_DEFAULT_LIST = ["2330", "2317", "0050", "TX00", "MTX00", "TM00", "UNF00"]
STOCK_MAX_LIST = 20
# 傳入 0 讓 SKCOM 自動配發可用 Page（避免後續新增自選股時覆蓋先前已訂閱的 Page 1）。
SKCOM_QUOTE_PAGE = 0
STOCK_BUCKET_SECS = 15          # 走勢圖每隔幾秒記一個點
STOCK_HIST_LEN = 1100           # 最多記幾個點（15 秒一點約可涵蓋整個交易日）
STOCK_ALERT_PCT = 0.8           # 較上次提醒起，漲跌超過幾 % 就視為大幅波動
STOCK_ALERT_COOLDOWN = 120      # 同一檔提醒的最短間隔（秒）
STOCK_LIMIT_PCT = 9.8           # 接近漲停、跌停（台股 ±10%）
STOCK_STALE_SECS = 15           # 超過幾秒沒收到報價，網頁顯示「報價中斷」
STOCK_SYMBOL_RE = re.compile(r"^[0-9A-Za-z]{1,8}$")
TW_TZ = timezone(timedelta(hours=8))

STOCK_TFS = {"1": 60, "5": 300, "15": 900, "30": 1800, "60": 3600, "D": 86400}   # K 棒週期（秒）
STOCK_TF_LABEL = {"1": "1 分", "5": "5 分", "15": "15 分", "30": "30 分", "60": "60 分", "D": "日"}
STOCK_BARS_MAX = 3000           # 每檔每個週期最多保留幾根 K 棒

stock_lock = threading.RLock()
# bars[代號][週期] = [[t, 開, 高, 低, 收, 量], ...]，t 是這根 K 棒開始時間（epoch 秒），由舊到新
STOCK = {"watchlist": [], "quotes": {}, "hist": {}, "bars": {}, "alerts": [], "alert_seq": 0, "last_tick": 0.0, "source": "",
         "price_alerts": [], "pa_seq": 0}
STOCK_MAX_PRICE_ALERTS = 30

def stock_load():
    wl, pas = [], []
    try:
        with open(STOCK_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        wl = [s for s in data.get("watchlist", []) if isinstance(s, str) and STOCK_SYMBOL_RE.match(s)]
        for a in data.get("price_alerts", []):                  # 到價通知（觸發一次就會移除）
            px = _num(a.get("price")) if isinstance(a, dict) else None
            if px and px > 0 and STOCK_SYMBOL_RE.match(str(a.get("symbol", ""))):
                pas.append({"id": 0, "symbol": str(a["symbol"]), "price": px, "dir": a.get("dir") if a.get("dir") in ("up", "down") else None})
    except Exception:
        pass
    STOCK["watchlist"] = (wl or list(STOCK_DEFAULT_LIST))[:STOCK_MAX_LIST]
    for a in pas[:STOCK_MAX_PRICE_ALERTS]:
        STOCK["pa_seq"] += 1
        a["id"] = STOCK["pa_seq"]
    STOCK["price_alerts"] = pas[:STOCK_MAX_PRICE_ALERTS]

def stock_save():
    try:
        os.makedirs(MEM_DIR, exist_ok=True)
        tmp = STOCK_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"watchlist": STOCK["watchlist"],
                       "price_alerts": [{"symbol": a["symbol"], "price": a["price"], "dir": a["dir"]} for a in STOCK["price_alerts"]]},
                      f, ensure_ascii=False)
        os.replace(tmp, STOCK_FILE)
    except Exception as e:
        print(f"[看盤] 自選股存檔失敗: {e}")

def _num(v):
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if math.isfinite(x) else None

stock_load()                    # 要在 _num 定義之後

def fmt_px(x):
    return "—" if x is None else ("%.2f" % x).rstrip("0").rstrip(".")

def stock_market_state():
    n = datetime.now(TW_TZ)
    if n.weekday() >= 5:
        return "休市"
    hm = n.hour * 60 + n.minute
    if 8 * 60 + 30 <= hm < 9 * 60:
        return "盤前"
    if 9 * 60 <= hm <= 13 * 60 + 30:
        return "盤中"
    return "已收盤"          # 這裡不處理國定假日

def _stock_alert(q, kind, text):
    STOCK["alert_seq"] += 1
    STOCK["alerts"].append({"id": STOCK["alert_seq"], "symbol": q["symbol"], "name": q.get("name", ""),
                            "kind": kind, "text": text, "ts": time.time()})
    del STOCK["alerts"][:-30]

def _bucket(ts, tf):
    """時間戳所屬 K 棒的開始時間（以台灣時間對齊）。"""
    p = STOCK_TFS[tf]
    local = int(ts) + 8 * 3600
    return local - local % p - 8 * 3600

def _bars_tick(sym, q, price, dv, now):
    """把一筆成交併進各週期的最後一根 K 棒（沒有就開新的）。呼叫時已持有 stock_lock。"""
    per = STOCK["bars"].setdefault(sym, {})
    for tf in STOCK_TFS:
        lst = per.setdefault(tf, [])
        t = _bucket(now, tf)
        if lst and lst[-1][0] == t:
            b = lst[-1]
            b[2], b[3], b[4] = max(b[2], price), min(b[3], price), price
            b[5] += dv
        elif not lst or lst[-1][0] < t:
            o = q["open"] if (tf == "D" and q.get("open")) else price
            lst.append([t, o, max(o, price), min(o, price), price, dv])
            del lst[:-STOCK_BARS_MAX]

def _price_alerts_check(q, price):
    """檢查使用者設的到價通知。條件在設定時決定：目標價在現價之上＝漲到就響，之下＝跌到就響。響過就移除。"""
    fired = False
    for a in list(STOCK["price_alerts"]):
        if a["symbol"] != q["symbol"]:
            continue
        tgt = a["price"]
        if a["dir"] is None and price != tgt:                   # 設定時還沒有報價，等第一筆報價再決定方向
            a["dir"] = "up" if tgt > price else "down"
            continue
        if price == tgt or (a["dir"] == "up" and price >= tgt) or (a["dir"] == "down" and price <= tgt):
            nm = f"{q['symbol']} {q.get('name', '')}".strip()
            _stock_alert(q, "price", f"{nm} 到價 {fmt_px(tgt)}（現價 {fmt_px(price)}）")
            STOCK["price_alerts"].remove(a)
            fired = True
    if fired:
        stock_save()

def _parse_bar_time(v):
    """接受 epoch 秒，或台灣時間字串（'2026-11-25'、'2026/11/25 09:05'、'20261125'、'20261125 0905'）。"""
    if isinstance(v, (int, float)) and math.isfinite(v):
        return int(v)
    s = re.sub(r"[^0-9]", "", str(v or ""))
    try:
        if len(s) == 8:
            d = datetime.strptime(s, "%Y%m%d")
        elif len(s) in (12, 14):
            d = datetime.strptime(s[:12], "%Y%m%d%H%M")
        else:
            return None
    except ValueError:
        return None
    return int(d.replace(tzinfo=TW_TZ).timestamp())

def stock_bars_merge(sym, tf, rows):
    """併入歷史 K 棒（相同時間的以傳進來的為準）。回傳接受幾根。"""
    if tf not in STOCK_TFS or not STOCK_SYMBOL_RE.match(sym):
        return 0
    good = {}
    for r in rows[:STOCK_BARS_MAX]:
        if not isinstance(r, dict):
            continue
        t = _parse_bar_time(r.get("t", r.get("time")))
        o, h, l, c = (_num(r.get(k, r.get(k2))) for k, k2 in (("o", "open"), ("h", "high"), ("l", "low"), ("c", "close")))
        v = _num(r.get("v", r.get("volume"))) or 0
        if t is None or None in (o, h, l, c) or min(o, h, l, c) <= 0:
            continue
        t = _bucket(t, tf)
        good[t] = [t, o, max(h, o, c), min(l, o, c), c, max(0, int(v))]
    if not good:
        return 0
    with stock_lock:
        lst = STOCK["bars"].setdefault(sym, {}).setdefault(tf, [])
        merged = {b[0]: b for b in lst}
        merged.update(good)
        STOCK["bars"][sym][tf] = [merged[k] for k in sorted(merged)][-STOCK_BARS_MAX:]
    return len(good)

def stock_ingest(t):
    """收下一筆報價。必要欄位：symbol、price。其餘（name、open、high、low、prev_close、bid、ask、
    volume＝這一筆的成交量、total_volume＝累計成交量、time）都是選填。"""
    sym = str(t.get("symbol", "")).strip().upper()
    price = _num(t.get("price"))
    if not STOCK_SYMBOL_RE.match(sym) or price is None or price <= 0:
        return False
    now = time.time()
    day = datetime.now(TW_TZ).strftime("%Y-%m-%d")
    with stock_lock:
        q = STOCK["quotes"].get(sym)
        if q is None or q.get("day") != day:                  # 新的一天：昨天的高低點與走勢不能留著
            q = {"symbol": sym, "name": (q or {}).get("name", ""), "day": day, "open": None, "high": None, "low": None,
                 "prev_close": None, "bid": None, "ask": None, "volume": 0, "alert_ref": None, "alert_ts": 0.0, "limit": None}
            STOCK["quotes"][sym] = q
            STOCK["hist"][sym] = deque(maxlen=STOCK_HIST_LEN)
        if t.get("name"):
            q["name"] = str(t["name"])[:20]
        for f in ("open", "prev_close", "bid", "ask"):
            v = _num(t.get(f))
            if v is not None and v > 0:
                q[f] = v
        q["price"] = price
        hi, lo = _num(t.get("high")), _num(t.get("low"))
        q["high"] = hi if hi else max(q["high"] or price, price)
        q["low"] = lo if lo else min(q["low"] or price, price)
        if q["open"] is None:
            q["open"] = price
        tv, vol = _num(t.get("total_volume")), _num(t.get("volume"))
        prev_vol, dv = q["volume"], 0                          # dv＝這一筆新增的量，K 棒要用
        if vol is not None and vol > 0:
            dv = int(vol)
        elif tv is not None and tv > prev_vol and prev_vol:
            dv = int(tv) - prev_vol
        if tv is not None and tv >= 0:
            q["volume"] = int(tv)
        elif vol is not None and vol > 0:
            q["volume"] += int(vol)
        q["time"] = str(t.get("time") or datetime.now(TW_TZ).strftime("%H:%M:%S"))[:12]
        q["recv"] = now
        pc = q["prev_close"]
        q["change"] = round(price - pc, 4) if pc else None
        q["pct"] = round((price - pc) / pc * 100, 2) if pc else None

        h = STOCK["hist"][sym]
        if h and now - h[-1][0] < STOCK_BUCKET_SECS:
            h[-1] = (h[-1][0], price)
        else:
            h.append((now, price))
        STOCK["last_tick"] = now
        _bars_tick(sym, q, price, dv, now)
        _price_alerts_check(q, price)

        if sym in STOCK["watchlist"]:                          # 只替自選股偵測波動
            nm = f"{sym} {q['name']}".strip()
            ref = q["alert_ref"]
            if ref is None:
                q["alert_ref"] = price
            else:
                move = (price - ref) / ref * 100
                if abs(move) >= STOCK_ALERT_PCT and now - q["alert_ts"] >= STOCK_ALERT_COOLDOWN:
                    _stock_alert(q, "move", f"{nm} 短時間內{'上漲' if move > 0 else '下跌'} {abs(move):.2f}%，現價 {fmt_px(price)}")
                    q["alert_ref"], q["alert_ts"] = price, now
            pct = q["pct"]
            if pct is not None:
                if pct >= STOCK_LIMIT_PCT and q["limit"] != "up":
                    q["limit"] = "up"
                    _stock_alert(q, "limit", f"{nm} 逼近漲停，現價 {fmt_px(price)}（{pct:+.2f}%）")
                elif pct <= -STOCK_LIMIT_PCT and q["limit"] != "down":
                    q["limit"] = "down"
                    _stock_alert(q, "limit", f"{nm} 逼近跌停，現價 {fmt_px(price)}（{pct:+.2f}%）")
                elif abs(pct) < STOCK_LIMIT_PCT - 0.3:
                    q["limit"] = None
    return True

def _spark(sym, n=60):
    pts = [p for _, p in STOCK["hist"].get(sym, ())]
    if len(pts) > n:
        step = len(pts) / float(n)
        pts = [pts[int(i * step)] for i in range(n - 1)] + [pts[-1]]
    return pts

def stock_public(sym):
    q = STOCK["quotes"].get(sym)
    if not q:
        return None
    out = {k: q.get(k) for k in ("symbol", "name", "price", "open", "high", "low", "prev_close", "bid", "ask",
                                 "volume", "change", "pct", "time")}
    out["age"] = round(time.time() - q["recv"], 1)
    out["spark"] = _spark(sym)
    return out

STOCK_RULES = ("看盤守則：你正陪岡部一起看盤。只能根據上面的報價數字發言，不要編造新聞、財報或漲跌的原因"
               "（不知道原因就老實說不知道，或當成好奇的假說提出來）；不要叫他買進或賣出、不要保證會漲會跌、不要預測目標價；"
               "可以指出數字上的事實（漲跌幅、成交量、離最高最低點多遠）、吐槽，或提出一個小問題。報價標示「報價中斷」時，不要把舊價格說成現在的行情。")

def chart_context(sym, tf, mas, lines):
    """使用者正在看的圖表：最近幾根 K 棒、均線位置、他畫的水平線。全部是算好的數字，交給 Gemini 照著說。"""
    if tf not in STOCK_TFS:
        return ""
    lst = STOCK["bars"].get(sym, {}).get(tf, [])
    if not lst:
        return ""
    closes = [b[4] for b in lst]
    last = closes[-1]
    out = [f"[{sym} {STOCK_TF_LABEL[tf]}K 線圖｜已有 {len(lst)} 根]"]
    fmt_t = "%m/%d" if tf == "D" else "%m/%d %H:%M"
    out.append("最近 6 根（舊→新）：" + "；".join(
        f"{datetime.fromtimestamp(b[0], TW_TZ):{fmt_t}} 開{fmt_px(b[1])} 高{fmt_px(b[2])} 低{fmt_px(b[3])} 收{fmt_px(b[4])} 量{b[5]}"
        for b in lst[-6:]))
    parts = []
    for p in mas[:8]:
        if len(closes) >= p:
            ma = sum(closes[-p:]) / p
            parts.append(f"MA{p}＝{fmt_px(round(ma, 2))}（現價在{'上' if last >= ma else '下'}，差 {abs(last - ma) / ma * 100:.2f}%）")
        else:
            parts.append(f"MA{p}＝資料不足")
    if parts:
        out.append("均線（收盤價）：" + "；".join(parts))
    if lines:
        out.append("他在圖上畫的水平線：" + "；".join(
            f"{fmt_px(x)}（現價在{'上' if last >= x else '下'}，差 {abs(last - x) / x * 100:.2f}%）" for x in lines[:20]))
    return "\n".join(out)

def parse_chart_arg(c):
    """前端送來的圖表狀態：{sym, tf, ma:[天數], lines:[價格]}。全部重新檢查過才使用。"""
    if not isinstance(c, dict):
        return None
    tf = str(c.get("tf", ""))
    if tf not in STOCK_TFS:
        return None
    mas = [int(x) for x in (c.get("ma") or []) if isinstance(x, (int, float)) and 1 <= x <= 500][:8]
    lines = [x for x in (_num(v) for v in (c.get("lines") or [])[:20]) if x is not None and x > 0]
    return {"tf": tf, "ma": mas, "lines": lines}

def stock_context(focus=None, chart=None):
    """把目前的自選股報價整理成文字，交給 Gemini。chart 有值時，一併附上圖表資訊。"""
    now = time.time()
    with stock_lock:
        wl = list(STOCK["watchlist"])
        if focus and focus not in wl:
            wl.insert(0, focus)
        lines = [f"[一起看盤中｜{datetime.now(TW_TZ):%H:%M}｜{stock_market_state()}]"]
        got = False
        for sym in wl:
            q = STOCK["quotes"].get(sym)
            if not q:
                lines.append(f"- {sym}：尚未收到報價")
                continue
            got = True
            stale = now - q["recv"] > STOCK_STALE_SECS
            chg = f"{q['change']:+.2f}（{q['pct']:+.2f}%）" if q.get("change") is not None else "漲跌未知"
            lines.append(f"- {sym} {q['name']}：{fmt_px(q['price'])} {chg}｜開 {fmt_px(q['open'])} 高 {fmt_px(q['high'])} 低 {fmt_px(q['low'])}"
                         f"｜累計量 {q['volume']:,} 張｜{q['time']}" + ("｜報價中斷（舊資料）" if stale else ""))
        if not got:
            lines.append("（目前一檔報價都沒有收到）")
        recent = [a["text"] for a in STOCK["alerts"] if now - a["ts"] < 600][-3:]
        if recent:
            lines.append("最近的波動：" + "；".join(recent))
        if chart and focus:
            ctx = chart_context(focus, chart["tf"], chart["ma"], chart["lines"])
            if ctx:
                lines.append(ctx)
    lines.append("（" + STOCK_RULES + "）")
    return "\n".join(lines)

def _stock_auth_ok():
    if STOCK_TOKEN:
        return request.headers.get("X-Stock-Token", "") == STOCK_TOKEN
    # 沒設 token 時只收本機。經過網址隧道／反向代理進來的請求會帶 X-Forwarded-For，一律當成外部。
    return request.remote_addr in ("127.0.0.1", "::1") and not request.headers.get("X-Forwarded-For")

@bp.route("/api/stock/tick", methods=["POST"])
def api_stock_tick():
    if not _stock_auth_ok():
        return jsonify({"error": "forbidden"}), 403
    d = request.get_json(silent=True)
    if isinstance(d, dict) and isinstance(d.get("ticks"), list):
        ticks, source = d["ticks"], str(d.get("source", ""))[:20]
    elif isinstance(d, dict):
        ticks, source = [d], str(d.get("source", ""))[:20]
    else:
        return jsonify({"error": "格式不正確"}), 400
    n = sum(1 for t in ticks[:500] if isinstance(t, dict) and stock_ingest(t))
    with stock_lock:
        if source:
            STOCK["source"] = source
        wl = list(STOCK["watchlist"])          # 報價來源送空的 ticks＝心跳，只為了拿回最新的自選股名單
        backfill = [s for s in wl if len(STOCK["bars"].get(s, {}).get("D", [])) < 5]   # 還沒有歷史 K 棒的，請報價來源補
    return jsonify({"ok": True, "accepted": n, "watchlist": wl, "backfill": backfill})

@bp.route("/api/stock/bars", methods=["GET", "POST"])
def api_stock_bars():
    if request.method == "POST":                                # 報價來源回補歷史 K 棒
        if not _stock_auth_ok():
            return jsonify({"error": "forbidden"}), 403
        d = request.get_json(silent=True) or {}
        sym, tf = str(d.get("symbol", "")).strip().upper(), str(d.get("tf", ""))
        rows = d.get("bars")
        if tf not in STOCK_TFS or not STOCK_SYMBOL_RE.match(sym) or not isinstance(rows, list):
            return jsonify({"error": "格式不正確（需要 symbol、tf＝1/5/15/30/60/D、bars 陣列）"}), 400
        return jsonify({"ok": True, "accepted": stock_bars_merge(sym, tf, rows)})
    sym, tf = request.args.get("symbol", "").strip().upper(), request.args.get("tf", "5")
    if tf not in STOCK_TFS or not STOCK_SYMBOL_RE.match(sym):
        return jsonify({"error": "參數不正確"}), 400
    try:
        limit = max(10, min(STOCK_BARS_MAX, int(request.args.get("limit", 300))))
        since = int(request.args.get("since", 0))
    except ValueError:
        return jsonify({"error": "參數不正確"}), 400
    with stock_lock:
        lst = STOCK["bars"].get(sym, {}).get(tf, [])
        reset = False
        if since:                                               # 只要「這個時間以後」的，讓前端每次輪詢只傳幾根
            out = []
            for b in reversed(lst):
                if b[0] < since:
                    break
                out.append(b)
            out.reverse()
            if len(out) > 500:
                out, reset = lst[-limit:], True
        else:
            out = lst[-limit:]
        out = [list(b) for b in out]
        q = STOCK["quotes"].get(sym)
        return jsonify({"symbol": sym, "tf": tf, "bars": out, "total": len(lst), "reset": reset,
                        "name": (q or {}).get("name", ""), "price": (q or {}).get("price")})

@bp.route("/api/stock/quotes")
def api_stock_quotes():
    from .skcom import skcom_status   # 放在函式內，避免和 skcom.py 互相 import
    try:
        since = int(request.args.get("alert_since", 0))
    except ValueError:
        since = 0
    with stock_lock:
        wl = list(STOCK["watchlist"])
        quotes = {s: stock_public(s) for s in wl if s in STOCK["quotes"]}
        alerts = [a for a in STOCK["alerts"] if a["id"] > since]
        age = round(time.time() - STOCK["last_tick"], 1) if STOCK["last_tick"] else None
        pas = [{"id": a["id"], "symbol": a["symbol"], "price": a["price"], "dir": a["dir"],
                "name": (STOCK["quotes"].get(a["symbol"]) or {}).get("name", "")} for a in STOCK["price_alerts"]]
        return jsonify({"watchlist": wl, "quotes": quotes, "alerts": alerts, "alert_seq": STOCK["alert_seq"], "price_alerts": pas,
                        "market": stock_market_state(), "feed": {"age": age, "source": STOCK["source"], "stale_after": STOCK_STALE_SECS},
                        "skcom": skcom_status()})

@bp.route("/api/stock/watchlist", methods=["POST"])
def api_stock_watchlist():
    from .skcom import skcom_sync_watchlist   # 放在函式內，避免和 skcom.py 互相 import
    d = request.get_json(silent=True) or {}
    with stock_lock:
        wl = STOCK["watchlist"]
        add = str(d.get("add", "")).strip().upper()
        rem = str(d.get("remove", "")).strip().upper()
        if add:
            if not STOCK_SYMBOL_RE.match(add):
                return jsonify({"error": "股票代號格式不正確（只能是英數字，最多 8 碼）"}), 400
            if add not in wl:
                if len(wl) >= STOCK_MAX_LIST:
                    return jsonify({"error": f"自選股最多 {STOCK_MAX_LIST} 檔"}), 400
                wl.append(add)
        if rem in wl:
            wl.remove(rem)
            STOCK["quotes"].pop(rem, None)
            STOCK["hist"].pop(rem, None)
            STOCK["bars"].pop(rem, None)
            STOCK["price_alerts"] = [a for a in STOCK["price_alerts"] if a["symbol"] != rem]
        stock_save()
        res_wl = list(wl)
    skcom_sync_watchlist()
    return jsonify({"watchlist": res_wl})

@bp.route("/api/stock/price_alerts", methods=["POST"])
def api_stock_price_alerts():
    """{"add": {"symbol": "2330", "price": 1000}} 或 {"remove": 編號}（remove 也可以給 {"symbol","price"} 依價格移除）。"""
    d = request.get_json(silent=True) or {}
    with stock_lock:
        pas = STOCK["price_alerts"]
        add = d.get("add")
        if isinstance(add, dict):
            sym, px = str(add.get("symbol", "")).strip().upper(), _num(add.get("price"))
            if sym not in STOCK["watchlist"]:
                return jsonify({"error": "請先把這檔加入自選股"}), 400
            if px is None or px <= 0:
                return jsonify({"error": "價格不正確"}), 400
            if any(a["symbol"] == sym and a["price"] == px for a in pas):
                return jsonify({"ok": True})
            if len(pas) >= STOCK_MAX_PRICE_ALERTS:
                return jsonify({"error": f"到價通知最多 {STOCK_MAX_PRICE_ALERTS} 個"}), 400
            cur = (STOCK["quotes"].get(sym) or {}).get("price")
            STOCK["pa_seq"] += 1
            pas.append({"id": STOCK["pa_seq"], "symbol": sym, "price": px,
                        "dir": None if cur is None or cur == px else ("up" if px > cur else "down")})
        rem = d.get("remove")
        if isinstance(rem, dict):
            sym, px = str(rem.get("symbol", "")).strip().upper(), _num(rem.get("price"))
            STOCK["price_alerts"] = [a for a in pas if not (a["symbol"] == sym and a["price"] == px)]
        elif isinstance(rem, int):
            STOCK["price_alerts"] = [a for a in pas if a["id"] != rem]
        stock_save()
        return jsonify({"ok": True, "count": len(STOCK["price_alerts"])})

@bp.route("/api/stock/react", methods=["POST"])
def api_stock_react():
    d = request.get_json(silent=True) or {}
    mode = d.get("mode", "ask")
    sym = str(d.get("symbol", "")).strip().upper()
    if sym and not STOCK_SYMBOL_RE.match(sym):
        sym = ""
    with stock_lock:
        have_any = bool(STOCK["quotes"])
        alert = next((a for a in STOCK["alerts"] if a["id"] == d.get("alert_id")), None)
    if not have_any:
        if mode == "alert":
            return jsonify({"skip": True})
        return jsonify({"error": "還沒有收到任何報價，請先在看盤面板登入群益帳號（或確認外部報價來源有在執行）。"}), 400

    fmt = "格式照舊（[EXPR:] 日文 中文）。"
    if mode == "alert":
        if not alert:
            return jsonify({"skip": True})
        if alert["kind"] == "price":
            message = (f"{stock_context(alert['symbol'])}\n[到價通知] {alert['text']}\n\n"
                       f"岡部設定的到價通知剛剛響了，他接起了電話。請以 Amadeus 的身分，像打電話來告訴他一樣，"
                       f"用最多兩句話說出是哪一檔、到了什麼價、現價多少，{fmt}")
        else:
            message = (f"{stock_context(alert['symbol'])}\n[剛剛發生] {alert['text']}\n\n"
                       f"請以 Amadeus 的身分，像坐在旁邊一起看盤的朋友，針對這個波動自然地插一句話（最多兩句、要簡短），{fmt}")
        note = f"（看盤：{alert['text']}）"
        compact = True
    else:
        who = f"其中特別是 {sym}" if sym else "整體"
        extra = clean_text(d.get("text"), 200)
        ask = f"岡部問：{extra}\n" if extra else ""
        message = (f"{stock_context(sym or None, parse_chart_arg(d.get('chart')) if sym else None)}\n{ask}岡部想聽聽你對目前盤面的看法（{who}）。"
                   f"請以 Amadeus 的身分，用三到四句以內說說你從這些數字看到什麼，最後可以丟一個小問題，{fmt}")
        note = f"（看盤：請她評論{sym or '目前盤面'}）" + (extra or "")
        compact = False
    response, err = ask_gemini(message, user_note=note, kind="stock", compact=compact, user_text=extra if mode != "alert" else "")
    if err:
        return jsonify({"error": err}), 500
    raw = response_text(response)
    if not raw:
        return jsonify({"skip": True})
    reply_html, queue_data = parse_reply(raw)
    return jsonify({"reply": reply_html, "queue": queue_data})
