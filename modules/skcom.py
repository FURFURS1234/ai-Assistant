"""群益 SKCOM 內建報價連線（COM / comtypes，只支援 Windows）。"""
import os
import time
import threading

from flask import request, jsonify, Blueprint

from .config import BASE_DIR
from .stock_watch import SKCOM_QUOTE_PAGE, STOCK, stock_ingest, stock_lock

bp = Blueprint("skcom", __name__)


# ================= 群益 SKCOM 內建報價連線（COM / comtypes） =================
sk_lock = threading.RLock()
SK_STATE = {
    "connected": False,
    "connecting": False,
    "ready": False,
    "uid": "",
    "status": "尚未登入群益（支援台股與期貨 TX00、MTX00、TM00、UNF00）",
    "error": "",
    "subscribed": set(),
}
_sk_thread = None
# 群益元件的登入狀態是整個程式共用的：登入成功一次之後，就算中斷報價連線，元件裡仍是「已登入」。
# 這時再呼叫一次 SKCenterLib_Login 會被元件拒絕（1129），所以重新連線時跳過登入，只重連報價主機。
_SK_SESSION = {"uid": None}
_sk_stop = threading.Event()
_sk_sync_req = threading.Event()


def _find_com_skcom_dll():
    base = BASE_DIR
    candidates = [
        os.path.join(base, "CapitalAPI_2.13.59_PythonExample", "元件", "x64", "SKCOM.dll"),
        os.path.join(base, "CapitalAPI_2.13.59_PythonExample", "PythonExampleV2", "Quote", "Quote", "SKCOM.dll"),
        os.path.join(base, "SKCOM.dll"),
    ]
    for p in candidates:
        if os.path.isfile(p):
            return p
    raise RuntimeError("找不到 COM 版 SKCOM.dll，請確認已放在 CapitalAPI_2.13.59_PythonExample\\PythonExampleV2\\Quote\\Quote\\SKCOM.dll")


def _skcom_dll_directories(dll_path):
    """傳回 SKCOM 與其同版本相依元件所在的資料夾（64 位元 Python）。"""
    api_root = os.path.join(BASE_DIR, "CapitalAPI_2.13.59_PythonExample")
    candidates = [os.path.dirname(dll_path), os.path.join(api_root, "元件", "x64")]
    # 保持順序、避免同一目錄重複加入 DLL 搜尋路徑。
    return list(dict.fromkeys(os.path.abspath(p) for p in candidates if os.path.isdir(p)))


def skcom_status():
    with sk_lock:
        return {
            "connected": SK_STATE["connected"],
            "connecting": SK_STATE["connecting"],
            "ready": SK_STATE["ready"],
            "status": SK_STATE["status"],
            "error": SK_STATE["error"],
        }


def skcom_sync_watchlist():
    _sk_sync_req.set()


def _skcom_worker(uid: str, pwd: str, login_done: threading.Event, login_res: dict):
    import ctypes
    from ctypes import wintypes
    import pythoncom
    import comtypes.client

    user32 = ctypes.windll.user32
    PM_REMOVE = 0x0001

    def _pump_win32_messages():
        """派發執行緒上所有 Win32 / ATL 隱藏視窗訊息，確保 SKCOM 事件回呼不遺漏。"""
        msg = wintypes.MSG()
        while user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_REMOVE):
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))

    def _pump_for(seconds: float):
        deadline = time.time() + max(0.0, seconds)
        while time.time() < deadline and not _sk_stop.is_set():
            _pump_win32_messages()
            comtypes.client.PumpEvents(0.02)
            _pump_win32_messages()

    pythoncom.CoInitialize()
    m_pSKQuote = None
    conn_reply = None
    conn_quote = None
    dll_directory_handles = []
    try:
        dll_path = _find_com_skcom_dll()
        # Quote 範例中的 SKCOM.dll 還依賴元件/x64 的 Solace、Proxy 等 DLL。
        # Flask 從專案根目錄啟動時，Windows 不一定會搜尋該資料夾。
        if hasattr(os, "add_dll_directory"):
            dll_directory_handles = [os.add_dll_directory(p) for p in _skcom_dll_directories(dll_path)]
        ctypes.WinDLL(dll_path)  # 及早拋出含 DLL 路徑的錯誤，避免 CreateObject 只回傳模糊 COM 失敗。
        print(f"[skcom] 使用 DLL：{dll_path}")
        comtypes.client.GetModule(dll_path)
        import comtypes.gen.SKCOMLib as sk

        m_pSKCenter = comtypes.client.CreateObject(sk.SKCenterLib, interface=sk.ISKCenterLib)
        m_pSKQuote = comtypes.client.CreateObject(sk.SKQuoteLib, interface=sk.ISKQuoteLib)
        m_pSKReply = comtypes.client.CreateObject(sk.SKReplyLib, interface=sk.ISKReplyLib)

        class _ReplyEvt:
            def OnReplyMessage(self, bstrUserID, bstrMessages):
                print(f"[skcom][OnReplyMessage] {bstrUserID}: {bstrMessages}")
                return -1

        def _ingest_com_stock(pSKStock):
            # 取 decimal 位數：期貨通常是 0（整數報價），股票通常是 2
            try:
                dec = int(getattr(pSKStock, "sDecimal", None) or getattr(pSKStock, "nDecimal", 0) or 0)
            except Exception:
                dec = 0
            pow10 = 10 ** max(0, dec)

            def px(v):
                try:
                    iv = int(v)
                except Exception:
                    return None
                return round(iv / pow10, max(0, dec)) if iv > 0 else None

            # nClose=0（盤前、盤後或快照未成交）時，依序改用 nOpen、nBid、nAsk、nHigh、nRef
            raw_close = int(getattr(pSKStock, "nClose", 0) or 0)
            if raw_close <= 0:
                for attr in ("nOpen", "nBid", "nAsk", "nHigh", "nRef"):
                    v = int(getattr(pSKStock, attr, 0) or 0)
                    if v > 0:
                        raw_close = v
                        break
            if raw_close <= 0:
                return False   # 完全沒有任何價格

            price = round(raw_close / pow10, max(0, dec))
            sym = str(getattr(pSKStock, "bstrStockNo", "") or "").strip()
            name = str(getattr(pSKStock, "bstrStockName", "") or "").strip()
            if not sym:
                return False
            print(f"[skcom] 報價 {sym} {name}: price={price} dec={dec} raw={raw_close}")
            ok = stock_ingest({
                "symbol": sym,
                "price": price,
                "name": name,
                "volume": int(getattr(pSKStock, "nTickQty", 0) or 0),
                "total_volume": int(getattr(pSKStock, "nTQty", 0) or 0) or None,
                "open": px(getattr(pSKStock, "nOpen", 0)),
                "high": px(getattr(pSKStock, "nHigh", 0)),
                "low": px(getattr(pSKStock, "nLow", 0)),
                "prev_close": px(getattr(pSKStock, "nRef", 0)),
                "bid": px(getattr(pSKStock, "nBid", 0)),
                "ask": px(getattr(pSKStock, "nAsk", 0)),
            })
            if ok:
                with stock_lock:
                    STOCK["source"] = "群益"
            return ok

        class _QuoteEvt:
            def OnConnection(self, nKind, nCode):
                msg = m_pSKCenter.SKCenterLib_GetReturnCodeMessage(nKind)
                print(f"[skcom][OnConnection] {nKind} {msg} (code={nCode})")
                if nKind == 3003:
                    with sk_lock:
                        SK_STATE["ready"] = True
                        SK_STATE["status"] = "已連線群益（即時報價中）"
                    _sk_sync_req.set()
                elif nKind == 3002:
                    with sk_lock:
                        SK_STATE["ready"] = False
                        SK_STATE["connected"] = False
                        SK_STATE["status"] = "群益行情已斷線"

            def OnNotifyQuoteLONG(self, sMarketNo, nIndex):
                try:
                    pSKStock = sk.SKSTOCKLONG()
                    pSKStock, nCode = m_pSKQuote.SKQuoteLib_GetStockByIndexLONG(sMarketNo, nIndex, pSKStock)
                    print(f"[skcom] OnNotifyQuoteLONG mkt={sMarketNo} idx={nIndex} code={nCode}")
                    if int(nCode) == 0:
                        _ingest_com_stock(pSKStock)
                except Exception as e:
                    print(f"[skcom] OnNotifyQuoteLONG 處理失敗: {e}")

            def OnNotifyQuote(self, sMarketNo, sStockidx):
                self.OnNotifyQuoteLONG(sMarketNo, sStockidx)

        conn_reply = comtypes.client.GetEvents(m_pSKReply, _ReplyEvt())
        conn_quote = comtypes.client.GetEvents(m_pSKQuote, _QuoteEvt())

        def poll_quote_snapshot(sym, quiet=False):
            """直接從 SKCOM 記憶體讀取最新報價快照（解決收盤後或 COM 事件未觸發時顯示「尚未收到報價」）。"""
            try:
                pSKStock = sk.SKSTOCKLONG()
                pSKStock, code = m_pSKQuote.SKQuoteLib_GetStockByNoLONG(sym, pSKStock)
                if int(code) == 0:
                    return _ingest_com_stock(pSKStock)
                if not quiet:
                    print(f"[skcom] 快照 {sym}: {code} {m_pSKCenter.SKCenterLib_GetReturnCodeMessage(code)}")
            except Exception as e:
                if not quiet:
                    print(f"[skcom] 快照 {sym} 例外: {e}")
            return False

        reuse = _SK_SESSION["uid"] is not None
        if reuse and _SK_SESSION["uid"] != uid:
            login_res["err"] = "群益元件在同一個程式裡只能登入一個帳號。要換帳號，請關掉網站視窗、重新啟動後再登入。"
            login_done.set()
            return
        if reuse:
            print("[skcom] 這個程式已經登入過群益，跳過登入，直接重新連線報價主機")
        else:
            m_pSKCenter.SKCenterLib_SetAuthority(0)
            for attempt in (1, 2):
                rc = m_pSKCenter.SKCenterLib_Login(uid, pwd)
                msg = m_pSKCenter.SKCenterLib_GetReturnCodeMessage(rc)
                print(f"[skcom] Login: {rc} {msg}")
                if rc == 1129 and attempt == 1:          # 上一次失敗後不到 5 秒：等一下再試一次
                    print("[skcom] 群益要求登入失敗後間隔 5 秒，5.5 秒後自動重試")
                    _pump_for(5.5)
                    continue
                break
            if rc != 0 and "ALREADY" not in str(msg).upper():
                hint = {1129: "（登入太頻繁：失敗後要等 5 秒再試）",
                        9997: "（登入失敗已達 5 次，群益規定要重新啟動程式：關掉網站視窗再執行一次）"}.get(int(rc), "")
                login_res["err"] = f"登入失敗（{rc}）：{msg}{hint}"
                login_done.set()
                return
            _SK_SESSION["uid"] = uid

        mc = m_pSKQuote.SKQuoteLib_EnterMonitorLONG()
        mmsg = m_pSKCenter.SKCenterLib_GetReturnCodeMessage(mc)
        print(f"[skcom] EnterMonitorLONG: {mc} {mmsg}")
        if mc != 0:
            login_res["err"] = f"連線報價主機失敗（{mc}）：{mmsg}" + ("。如果一直失敗，請重新啟動程式再登入" if reuse else "")
            login_done.set()
            return

        with sk_lock:
            SK_STATE["connected"] = True
            SK_STATE["connecting"] = False
            SK_STATE["uid"] = uid
            SK_STATE["subscribed"] = set()
            SK_STATE["status"] = "已連線，等待商品就緒..."
        login_res["ok"] = True
        login_done.set()

        last_snapshot_poll = 0.0
        while not _sk_stop.is_set():
            _pump_win32_messages()
            comtypes.client.PumpEvents(0.03)
            _pump_win32_messages()

            if _sk_sync_req.is_set():
                _sk_sync_req.clear()
                with sk_lock:
                    ready = SK_STATE["ready"]
                    subscribed = set(SK_STATE["subscribed"])
                if ready:
                    with stock_lock:
                        current = set(STOCK["watchlist"])
                    added = sorted(current - subscribed)
                    removed = sorted(subscribed - current)
                    if added:
                        symbols = ",".join(added)
                        try:
                            assigned_page, rrc = m_pSKQuote.SKQuoteLib_RequestStocks(SKCOM_QUOTE_PAGE, symbols)
                            rmsg = m_pSKCenter.SKCenterLib_GetReturnCodeMessage(rrc)
                            print(f"[skcom] 訂閱 Page {SKCOM_QUOTE_PAGE}（實際 Page {assigned_page}）{symbols}: {rrc} {rmsg}")
                            if int(rrc) == 0:
                                with sk_lock:
                                    SK_STATE["subscribed"].update(added)
                            else:
                                # 若整批中有單一無效代號導致失敗，改逐檔訂閱避免整批失效
                                for sym in added:
                                    ap, srrc = m_pSKQuote.SKQuoteLib_RequestStocks(SKCOM_QUOTE_PAGE, sym)
                                    smsg = m_pSKCenter.SKCenterLib_GetReturnCodeMessage(srrc)
                                    print(f"[skcom] 逐檔訂閱 {sym}（Page {ap}）: {srrc} {smsg}")
                                    if int(srrc) == 0:
                                        with sk_lock:
                                            SK_STATE["subscribed"].add(sym)
                        except Exception as e:
                            print(f"[skcom] 訂閱 {symbols} 失敗: {e}")
                        # 等待約 0.35 秒讓主機回傳初始行情，再主動撈一次快照
                        _pump_for(0.35)
                        for sym in added:
                            poll_quote_snapshot(sym)
                        last_snapshot_poll = time.time()
                    for sym in removed:
                        try:
                            rrc = m_pSKQuote.SKQuoteLib_CancelRequestStocks(sym)
                            print(f"[skcom] 取消訂閱 {sym}: {rrc}")
                            with sk_lock:
                                SK_STATE["subscribed"].discard(sym)
                        except Exception as e:
                            print(f"[skcom] 取消訂閱 {sym} 失敗: {e}")

            # 定期保底快照輪詢（每 1.5 秒）：補齊尚未收到推播或收盤後的最新報價
            now_t = time.time()
            if now_t - last_snapshot_poll >= 1.5:
                last_snapshot_poll = now_t
                with sk_lock:
                    ready = SK_STATE["ready"]
                    sub_list = sorted(SK_STATE["subscribed"])
                if ready and sub_list:
                    for sym in sub_list:
                        with stock_lock:
                            q = STOCK["quotes"].get(sym)
                            need_poll = (q is None) or (now_t - q.get("recv", 0.0) >= 2.0)
                        if need_poll:
                            poll_quote_snapshot(sym, quiet=(q is not None))
    except Exception as e:
        if not login_done.is_set():
            login_res["err"] = str(e)
            login_done.set()
        with sk_lock:
            SK_STATE["error"] = str(e)
            SK_STATE["status"] = f"群益連線錯誤：{e}"
        print(f"[skcom] 背景執行錯誤: {e}")
    finally:
        if m_pSKQuote is not None:
            try:
                m_pSKQuote.SKQuoteLib_LeaveMonitor()
            except Exception:
                pass
        conn_reply = None
        conn_quote = None
        dll_directory_handles = []
        with sk_lock:
            SK_STATE["connected"] = False
            SK_STATE["connecting"] = False
            SK_STATE["ready"] = False
            SK_STATE["subscribed"] = set()
        pythoncom.CoUninitialize()


def skcom_login(uid: str, pwd: str):
    global _sk_thread
    uid = (uid or "").strip().upper()
    pwd = pwd or ""
    if not uid or not pwd:
        return False, "請輸入群益帳號與密碼"
    with sk_lock:
        if SK_STATE["connecting"]:
            return False, "正在連線中，請稍候"
        if SK_STATE["connected"]:
            return True, ""
        SK_STATE["connecting"] = True
        SK_STATE["error"] = ""
        SK_STATE["status"] = "正在登入群益..."
    _sk_stop.clear()
    _sk_sync_req.clear()
    login_done = threading.Event()
    login_res = {"ok": False, "err": ""}
    _sk_thread = threading.Thread(target=_skcom_worker, args=(uid, pwd, login_done, login_res), daemon=True)
    _sk_thread.start()
    login_done.wait(timeout=20)
    if not login_res["ok"]:
        err = login_res["err"] or "登入逾時，請再試一次"
        _sk_stop.set()
        with sk_lock:
            SK_STATE["connecting"] = False
            SK_STATE["connected"] = False
            SK_STATE["error"] = err
            SK_STATE["status"] = err
        return False, err
    return True, ""


def skcom_logout():
    _sk_stop.set()
    with sk_lock:
        SK_STATE["connected"] = False
        SK_STATE["connecting"] = False
        SK_STATE["ready"] = False
        SK_STATE["subscribed"] = set()
        SK_STATE["status"] = "已中斷群益連線"
        SK_STATE["error"] = ""


def start_skcom_auto():
    uid = os.environ.get("CAPITAL_ID", "").strip()
    pwd = os.environ.get("CAPITAL_PASSWORD", "")
    if uid and pwd:
        threading.Thread(target=skcom_login, args=(uid, pwd), daemon=True).start()


@bp.route("/api/stock/skcom/login", methods=["POST"])
def api_stock_skcom_login():
    d = request.get_json(silent=True) or {}
    ok, err = skcom_login(d.get("uid", ""), d.get("pwd", ""))
    if not ok:
        return jsonify({"error": err, "skcom": skcom_status()}), 400
    return jsonify({"ok": True, "skcom": skcom_status()})


@bp.route("/api/stock/skcom/logout", methods=["POST"])
def api_stock_skcom_logout():
    skcom_logout()
    return jsonify({"ok": True, "skcom": skcom_status()})
