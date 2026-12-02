#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
Amadeus 看盤的「報價來源」。

這支程式獨立執行（和 web_amadeus.py 分開），負責把即時報價與歷史 K 棒送到 Amadeus 網站。
分開的原因：群益的 SKCOM 是 Windows 的 COM 元件，有自己的訊息迴圈與非同步機制，
放在 Flask（尤其是 debug 模式會啟動兩個行程）裡面很容易互相干擾。

帳號密碼只會出現在這支程式（你的電腦上），不會送到網站，也不會送給 Gemini：
    PowerShell：  $env:CAPITAL_ID="你的身分證字號"; $env:CAPITAL_PASSWORD="你的密碼"
    沒設的話，啟動時會問你（密碼輸入時不顯示），不會存檔。

用法（Windows、Python 3.8 以上，只用標準函式庫）：
    python stock_feed.py --source sim       # 模擬報價：先用它確認網頁與 Amadeus 都正常
    python stock_feed.py --source skcom     # 群益真實報價

在別的程式裡呼叫：
    from stock_feed import Feed
    feed = Feed("http://127.0.0.1:5000", on_backfill=my_func); feed.start()
    feed.emit("2330", 1000.0, name="台積電", volume=3, bid=999.5, ask=1000, prev_close=995)
    # feed.symbols() 是網頁上目前的自選股；網頁需要某檔的歷史 K 棒時會呼叫 on_backfill("2330")，
    # 你在裡面用 feed.post_bars("2330", "D", [...]) 把歷史 K 棒送過去。

emit() 的欄位：symbol、price 必填；其餘選填：
    name 名稱、volume 這一筆的成交量、total_volume 當日累計量、
    open / high / low / prev_close（開、高、低、昨收）、bid / ask（買一、賣一）、time（"HH:MM:SS"）

post_bars(symbol, tf, bars)：tf 是 "1" "5" "15" "30" "60" "D"；bars 是 dict 的 list，每根：
    t（這根 K 棒「開始」的時間：epoch 秒，或台灣時間字串如 "2026-11-25"、"2026/11/25 09:05"）、
    o 開、h 高、l 低、c 收、v 量。
"""
import argparse
import calendar
import datetime
import getpass
import json
import os
import queue
import random
import sys
import threading
import time
import urllib.error
import urllib.request

DEFAULT_SERVER = "http://127.0.0.1:5000"


class Feed:
    """把報價與 K 棒送到 Amadeus 網站。可以在任何執行緒呼叫 emit() / post_bars()。
    網站暫時連不上時，報價每一檔只保留最新的一筆，恢復後再補送，不會越積越多。"""

    def __init__(self, server=DEFAULT_SERVER, token="", source="skcom", interval=0.5, on_backfill=None):
        self.base = server.rstrip("/") + "/api/stock"
        self.token = token
        self.source = source
        self.interval = interval
        self.on_backfill = on_backfill
        self._pending = {}
        self._lock = threading.Lock()
        self._symbols = []
        self._stop = threading.Event()
        self._threads = []
        self._ok = None            # 上一次送出是否成功（只在狀態改變時印訊息）
        self._last_beat = 0.0
        self._bf_q = queue.Queue()
        self._bf_last = {}

    # ---- 對外 ----
    def start(self):
        for target, name in ((self._loop, "stock-feed"), (self._backfill_worker, "stock-backfill")):
            t = threading.Thread(target=target, name=name, daemon=True)
            t.start()
            self._threads.append(t)
        return self

    def stop(self):
        self._stop.set()
        for t in self._threads:
            t.join(timeout=3)

    def symbols(self):
        """網頁上目前的自選股（每次送出報價或心跳時更新）。"""
        with self._lock:
            return list(self._symbols)

    def emit(self, symbol, price, **fields):
        tick = {"symbol": str(symbol), "price": price}
        tick.update({k: v for k, v in fields.items() if v is not None})
        with self._lock:
            old = self._pending.get(tick["symbol"])
            if old is not None and "volume" in tick and "volume" in old:
                tick["volume"] += old["volume"]          # 合併同一檔的多筆：成交量相加，其餘取最新
            self._pending[tick["symbol"]] = tick

    def post_bars(self, symbol, tf, bars):
        """送歷史 K 棒。成功回傳網站接受的根數。"""
        res = self._request("/bars", {"symbol": str(symbol), "tf": str(tf), "bars": bars}, timeout=30)
        return res.get("accepted", 0)

    # ---- 內部 ----
    def _request(self, path, payload, timeout=5):
        headers = {"Content-Type": "application/json"}
        if self.token:
            headers["X-Stock-Token"] = self.token
        req = urllib.request.Request(self.base + path, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))

    def _loop(self):
        delay = self.interval
        while not self._stop.is_set():
            with self._lock:
                batch = list(self._pending.values())
                self._pending = {}
            if not batch and time.time() - self._last_beat < 5:
                self._stop.wait(self.interval)
                continue
            try:
                res = self._request("/tick", {"source": self.source, "ticks": batch})
                self._last_beat = time.time()
                with self._lock:
                    self._symbols = list(res.get("watchlist", []))
                if self._ok is False:
                    print("[feed] 已重新連上 Amadeus 網站")
                self._ok = True
                delay = self.interval
                if self.on_backfill:                      # 網站說哪幾檔還沒有歷史 K 棒（同一檔 2 分鐘內不重複要求）
                    for s in res.get("backfill", []):
                        if time.time() - self._bf_last.get(s, 0) > 120:
                            self._bf_last[s] = time.time()
                            self._bf_q.put(s)
            except urllib.error.HTTPError as e:
                self._report(f"網站拒絕了報價（HTTP {e.code}）。"
                             + ("若有設定 AMADEUS_STOCK_TOKEN，請用 --token 帶上同一組。" if e.code == 403 else ""))
                delay = 3
            except Exception as e:
                self._report(f"連不上 Amadeus 網站（{self.base}）：{e}")
                delay = 3
            if self._ok is False:
                with self._lock:                         # 沒送成功的報價放回去（比較新的優先）
                    for t in batch:
                        self._pending.setdefault(t["symbol"], t)
            self._stop.wait(delay)

    def _backfill_worker(self):
        while not self._stop.is_set():
            try:
                sym = self._bf_q.get(timeout=0.5)
            except queue.Empty:
                continue
            try:
                self.on_backfill(sym)
            except Exception as e:
                print(f"[feed] 回補 {sym} 的歷史 K 棒失敗：{e}")

    def _report(self, msg):
        if self._ok is not False:
            print("[feed] " + msg)
        self._ok = False


# ======================================================================
# 模擬報價：不需要群益帳號，用來測試網頁與 Amadeus 的反應
# ======================================================================
SIM_NAMES = {"2330": "台積電", "2317": "鴻海", "0050": "元大台灣50", "2454": "聯發科", "2412": "中華電"}


def tw_tick(price):
    """台股升降單位"""
    for limit, step in ((10, 0.01), (50, 0.05), (100, 0.1), (500, 0.5), (1000, 1.0)):
        if price < limit:
            return step
    return 5.0


def _tw_epoch(d, hh, mm):
    """台灣時間 d 日 hh:mm 的 epoch 秒"""
    return calendar.timegm((d.year, d.month, d.day, hh, mm, 0)) - 8 * 3600


class Sim:
    def __init__(self, feed, volatile=False):
        self.feed, self.volatile, self.rng, self.state = feed, volatile, random.Random(), {}

    def _st(self, sym):
        if sym not in self.state:
            base = 20 + (sum(map(ord, sym)) * 7919) % 900
            base = round(base / tw_tick(base)) * tw_tick(base)
            self.state[sym] = {"prev": base, "price": base, "open": None, "high": base, "low": base}
        return self.state[sym]

    def backfill(self, sym):
        """產生歷史 K 棒：400 根日 K，以及最近 6 個交易日的 1 分 K（再彙整成 5/15/30/60 分）。"""
        rng, prev = self.rng, self._st(sym)["prev"]
        today = datetime.datetime.utcnow() + datetime.timedelta(hours=8)
        day = today.date()
        days = []                                  # 由新到舊的交易日（不含今天）
        while len(days) < 400:
            day -= datetime.timedelta(days=1)
            if day.weekday() < 5:
                days.append(day)
        close, daily = prev, []                    # 從昨收往回推，讓歷史接得上即將開始的即時報價
        for d in days:
            ret = rng.gauss(0, 0.012)
            opn = close / (1 + ret)
            hi = max(opn, close) * (1 + abs(rng.gauss(0, 0.005)))
            lo = min(opn, close) * (1 - abs(rng.gauss(0, 0.005)))
            daily.append({"d": d, "o": opn, "h": hi, "l": lo, "c": close, "v": rng.randint(5000, 60000)})
            close = opn * (1 + rng.gauss(0, 0.003))
        daily.reverse()
        self.feed.post_bars(sym, "D", [{"t": x["d"].strftime("%Y-%m-%d"), "o": round(x["o"], 2), "h": round(x["h"], 2),
                                       "l": round(x["l"], 2), "c": round(x["c"], 2), "v": x["v"]} for x in daily])
        one = []
        for x in daily[-6:]:
            n, o, c = 270, x["o"], x["c"]
            w, walk = 0.0, [0.0]
            for _ in range(n):
                w += rng.gauss(0, 1)
                walk.append(w)
            sigma = max(x["h"] - x["l"], o * 0.004) / 14.0
            path = [o + (c - o) * i / n + sigma * (walk[i] - walk[n] * i / n) for i in range(n + 1)]
            path = [min(max(p, x["l"]), x["h"]) for p in path]
            for i in range(n):
                a, b = path[i], path[i + 1]
                hh, mm = divmod(9 * 60 + i, 60)
                one.append({"t": _tw_epoch(x["d"], hh, mm), "o": a, "h": max(a, b) + abs(rng.gauss(0, sigma / 4)),
                            "l": min(a, b) - abs(rng.gauss(0, sigma / 4)), "c": b, "v": rng.randint(20, 400)})
        self.feed.post_bars(sym, "1", [{"t": b["t"], "o": round(b["o"], 2), "h": round(b["h"], 2), "l": round(b["l"], 2),
                                        "c": round(b["c"], 2), "v": b["v"]} for b in one])
        for tf, mins in (("5", 5), ("15", 15), ("30", 30), ("60", 60)):
            groups = {}
            for b in one:
                groups.setdefault(b["t"] - (b["t"] + 8 * 3600) % (mins * 60), []).append(b)
            rows = [{"t": t, "o": round(g[0]["o"], 2), "h": round(max(b["h"] for b in g), 2), "l": round(min(b["l"] for b in g), 2),
                     "c": round(g[-1]["c"], 2), "v": sum(b["v"] for b in g)} for t, g in sorted(groups.items())]
            self.feed.post_bars(sym, tf, rows)
        print(f"[feed] 已回補 {sym} 的模擬歷史 K 棒")

    def run(self):
        print("[feed] 模擬報價執行中（價格是亂數產生的，不是真的行情）。Ctrl+C 結束。")
        rng = self.rng
        while True:
            for sym in self.feed.symbols():
                s = self._st(sym)
                if rng.random() > 0.6:
                    continue
                step = tw_tick(s["price"])
                move = rng.randint(-2, 2) * step
                if rng.random() < (0.04 if self.volatile else 0.004):   # 偶爾來一根大的，測試「大幅波動」會不會觸發
                    move += rng.choice((-1, 1)) * round(s["price"] * 0.012 / step) * step
                s["price"] = round(max(step, s["price"] + move), 2)
                s["open"] = s["open"] or s["price"]
                s["high"], s["low"] = max(s["high"], s["price"]), min(s["low"], s["price"])
                self.feed.emit(sym, s["price"], name=SIM_NAMES.get(sym, ""), volume=rng.randint(1, 40),
                               bid=round(s["price"] - step, 2), ask=s["price"], open=s["open"],
                               high=s["high"], low=s["low"], prev_close=s["prev"])
            time.sleep(0.4)


# ======================================================================
# 群益 skcom
# ======================================================================
PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_SKCOM_DLL = os.path.join(
    PROJECT_DIR,
    "CapitalAPI_2.13.59_PythonExample",
    "PythonExampleV2",
    "Quote",
    "Quote",
    "SKCOM.dll",
)
DEFAULT_SKCOM_DEPENDENCY_DIR = os.path.join(
    PROJECT_DIR, "CapitalAPI_2.13.59_PythonExample", "元件", "x64"
)


def get_credentials():
    """帳號密碼：先讀環境變數，沒有就在這裡問（密碼不顯示、不存檔）。只會用在登入群益，不會送到網站。"""
    uid = os.environ.get("CAPITAL_ID") or input("群益帳號（身分證字號）：").strip()
    pwd = os.environ.get("CAPITAL_PASSWORD") or getpass.getpass("群益密碼（輸入時不會顯示）：")
    return uid, pwd


def _load_sk(dll_path=None):
    """載入群益的 ctypes 範例包裝器，並明確使用指定版本的 SKCOM.dll。

    SKCOM.dll 不是單一檔案：同版本的 Solace/Proxy 等相依 DLL 必須一起被
    Windows 找到。預設使用使用者確認可連線的 PythonExampleV2\Quote 版本。
    """
    dll_path = os.path.abspath(dll_path or os.environ.get("CAPITAL_SKCOM_DLL", DEFAULT_SKCOM_DLL))
    if not os.path.isfile(dll_path):
        raise SystemExit(f"找不到 SKCOM.dll：{dll_path}")
    dependency_dir = os.path.abspath(os.environ.get("CAPITAL_SKCOM_DEPENDENCY_DIR", DEFAULT_SKCOM_DEPENDENCY_DIR))
    if not os.path.isdir(dependency_dir):
        raise SystemExit(f"找不到 SKCOM.dll 的相依元件資料夾：{dependency_dir}")

    tester_dir = os.path.join(
        PROJECT_DIR,
        "CapitalAPI_2.13.59_PythonExample",
        "SKDLLPythonTester",
    )
    if not os.path.isdir(tester_dir):
        raise SystemExit(f"找不到群益範例資料夾：{tester_dir}")
    if tester_dir not in sys.path:
        sys.path.insert(0, tester_dir)
    # SKDLLPython.py 在 import 時就 WinDLL()；必須在它之前設定實際 DLL 與相依檔位置。
    os.environ["CAPITAL_SKCOM_DLL"] = dll_path
    os.environ["CAPITAL_SKCOM_DEPENDENCY_DIR"] = dependency_dir
    try:
        from SKDLLPython import SK
    except OSError as e:
        raise SystemExit(
            f"載入 SKCOM.dll 失敗：{e}\n"
            "請確認 Python 與 SKCOM.dll 位元數一致（64 位元 Python 需搭配 x64 DLL），且已安裝 VC++ 執行期元件。"
        )
    print(f"[skcom] 使用 DLL：{dll_path}")
    print(f"[skcom] 相依元件：{dependency_dir}")
    return SK


def _fmt_deal_time(deal_time):
    if not deal_time or deal_time <= 0:
        return None
    s = f"{int(deal_time):06d}"
    return f"{s[0:2]}:{s[2:4]}:{s[4:6]}"


def run_skcom(feed, dll_path=None):
    SK = _load_sk(dll_path)
    uid, pwd = get_credentials()
    if not uid or not pwd:
        raise SystemExit("帳號或密碼不可為空。")

    stocks_ready = threading.Event()
    subscribed = set()
    MARKET_PRICE = 2147483647

    def on_reply(login_id, message):
        print(f"[skcom][OnReplyMessage] {login_id}: {message}")

    def on_connection(login_id, code):
        msg = SK.GetMessage(code)
        print(f"[skcom][OnConnection] {login_id}: {code} {msg}")
        if code == 3003:  # SK_SUBJECT_CONNECTION_STOCKS_READY
            stocks_ready.set()
        elif code == 3002:  # 斷線
            stocks_ready.clear()

    def on_quote(market_no, stock_no):
        try:
            s = SK.SKQuoteLib_GetStockByStockNo(market_no, stock_no)
        except Exception as e:
            print(f"[skcom] 讀取 {stock_no} 報價失敗：{e}")
            return
        if s.nCode != 0 or s.nClose <= 0:
            return
        pow10 = 10 ** max(0, int(s.nDecimal))
        px = lambda v: round(v / pow10, s.nDecimal) if v and v != MARKET_PRICE and v > 0 else None
        price = px(s.nClose)
        if price is None:
            return
        feed.emit(
            s.strStockNo,
            price,
            name=s.strStockName,
            volume=s.nTickQty if s.nTickQty > 0 else 0,
            total_volume=s.nTQty if s.nTQty >= 0 else None,
            open=px(s.nOpen),
            high=px(s.nHigh),
            low=px(s.nLow),
            prev_close=px(s.nRef),
            bid=px(s.nBid),
            ask=px(s.nAsk),
            time=_fmt_deal_time(s.nDealTime),
        )

    SK.OnReplyMessage(on_reply)
    SK.OnConnection(on_connection)
    SK.OnNotifyQuoteLONG(on_quote)

    res = SK.Login(uid, pwd, 0)  # 0: 正式
    print(f"[skcom] Login: {res.Code} {SK.GetMessage(res.Code)}")
    if res.Code != 0:
        raise SystemExit(f"群益登入失敗（{res.Code}）：{SK.GetMessage(res.Code)}")

    conn_code = SK.ManageServerConnection(uid, 0, 1)  # 0: 連線, 1: 國內行情
    print(f"[skcom] 連線國內行情主機: {conn_code} {SK.GetMessage(conn_code)}")
    if conn_code != 0:
        raise SystemExit(f"連線國內行情主機失敗（{conn_code}）：{SK.GetMessage(conn_code)}")

    print("[skcom] 等待報價商品載入完成（代碼 3003）...")
    if not stocks_ready.wait(timeout=30):
        print("[skcom] 尚未收到 3003 就緒通知，仍嘗試訂閱自選股...")

    print("[skcom] 群益即時報價執行中，Ctrl+C 結束。")
    try:
        while True:
            current = set(feed.symbols())
            added = sorted(current - subscribed)
            removed = sorted(subscribed - current)
            if added:
                rc = SK.SKQuoteLib_RequestStocks(",".join(added))
                print(f"[skcom] 訂閱 {','.join(added)}: {rc} {SK.GetMessage(rc)}")
                if rc == 0:
                    subscribed.update(added)
            if removed:
                rc = SK.SKQuoteLib_CancelRequestStocks(",".join(removed))
                print(f"[skcom] 取消訂閱 {','.join(removed)}: {rc} {SK.GetMessage(rc)}")
                subscribed.difference_update(removed)
            time.sleep(1.0)
    finally:
        if subscribed:
            try:
                SK.SKQuoteLib_CancelRequestStocks(",".join(sorted(subscribed)))
            except Exception:
                pass
        try:
            SK.ManageServerConnection(uid, 1, 1)  # 1: 斷線, 1: 國內行情
        except Exception:
            pass


def main():
    ap = argparse.ArgumentParser(description="Amadeus 看盤報價來源")
    ap.add_argument("--source", choices=("sim", "skcom"), default="sim")
    ap.add_argument("--server", default=DEFAULT_SERVER, help="Amadeus 網站位址（預設 %(default)s）")
    ap.add_argument("--token", default=os.environ.get("AMADEUS_STOCK_TOKEN", ""),
                    help="網站若設定了 AMADEUS_STOCK_TOKEN，這裡要帶同一組（預設讀同名環境變數）")
    ap.add_argument("--volatile", action="store_true", help="（模擬用）讓價格常常大幅跳動，方便測試她的反應")
    ap.add_argument("--skcom-dll", default=os.environ.get("CAPITAL_SKCOM_DLL", DEFAULT_SKCOM_DLL),
                    help="SKCOM.dll 完整路徑（預設為 PythonExampleV2/Quote/Quote/SKCOM.dll）")
    args = ap.parse_args()

    if args.source == "sim":
        feed = Feed(args.server, args.token, source="模擬")
        sim = Sim(feed, args.volatile)
        feed.on_backfill = sim.backfill
        feed.start()
        runner = sim.run
    else:
        feed = Feed(args.server, args.token, source="群益").start()
        runner = lambda: run_skcom(feed, args.skcom_dll)
    try:
        runner()
    except KeyboardInterrupt:
        print("\n[feed] 結束")
    finally:
        feed.stop()


if __name__ == "__main__":
    sys.exit(main())
