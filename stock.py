import csv
import getpass
import os
import time
import pythoncom
import comtypes.client as cc

_HERE = os.path.dirname(os.path.abspath(__file__))
DLL_PATH = os.environ.get("CAPITAL_SKCOM_DLL") or next(
    (p for p in (os.path.join(_HERE, "CapitalAPI_2.13.59_PythonExample", "元件", "x64", "SKCOM.dll"),
                 r"C:\CapitalAPI_2.13.59_PythonExample\元件\x64\SKCOM.dll") if os.path.isfile(p)),
    os.path.join(_HERE, "CapitalAPI_2.13.59_PythonExample", "元件", "x64", "SKCOM.dll"))   # 群益 SDK 放在別處就設定 CAPITAL_SKCOM_DLL
cc.GetModule(DLL_PATH)
import comtypes.gen.SKCOMLib as sk

# === 下載參數設定 ===
SYMBOL = "TMF00"        # 必須是 TMF00（微台近月連續，只有兩個 0）
KLINE_TYPE = 0        # 0: 分K, 4: 日K, 5: 週K, 6: 月K
MINUTE_NUMBER = 1     # 1代表1分K
TRADE_SESSION = 0     # 0: 全盤(含夜盤), 1: 僅日盤

# 分段查詢區間（避免單次請求跨度過大被主機拒絕）
DATE_RANGES = [
    ("20241101", "20250531"),
    ("20250601", "20251130"),
    ("20251201", "20260531"),
    ("20260601", "20261128"),
]

OUTPUT_DIR = os.environ.get("STOCK_OUTPUT_DIR") or r"C:\stock"   # 想存到別處就設定 STOCK_OUTPUT_DIR
CSV_PATH = os.path.join(OUTPUT_DIR, "tmf_kline.csv")
os.makedirs(OUTPUT_DIR, exist_ok=True)

skC = cc.CreateObject(sk.SKCenterLib, interface=sk.ISKCenterLib)
skQ = cc.CreateObject(sk.SKQuoteLib, interface=sk.ISKQuoteLib)
skR = cc.CreateObject(sk.SKReplyLib, interface=sk.ISKReplyLib)

all_rows = []
chunk_rows = []
is_ready = False
last_recv_time = 0.0


class SKReplyEvent:
    def OnReplyMessage(self, bstrUserID, bstrMessages):
        print(f"[系統公告] {bstrMessages}")
        return -1


class SKQuoteEvent:
    def OnConnection(self, nKind, nCode):
        global is_ready
        print(f"[連線狀態] nKind={nKind}, nCode={nCode}")
        if nKind == 3003:
            is_ready = True

    def OnNotifyKLineData(self, bstrStockNo, bstrData):
        global last_recv_time
        last_recv_time = time.time()
        parts = [item.strip() for item in bstrData.split(",")]
        chunk_rows.append(parts)


def main():
    global chunk_rows, last_recv_time

    user_id = input("請輸入群益身分證字號: ").strip().upper()
    password = getpass.getpass("請輸入電子交易密碼（輸入時畫面不會顯示字元）: ").strip()

    conn_r = cc.GetEvents(skR, SKReplyEvent())
    conn_q = cc.GetEvents(skQ, SKQuoteEvent())

    print("正在登入群益 API...")
    n_code = skC.SKCenterLib_LoginSetQuote(user_id, password, "Y")
    if n_code != 0:
        msg = skC.SKCenterLib_GetReturnCodeMessage(n_code)
        print(f"登入失敗，錯誤碼: {n_code} ({msg})")
        return

    print("登入成功，連線報價伺服器...")
    skQ.SKQuoteLib_EnterMonitorLONG()

    try:
        # 等待商品檔載入完成 (nKind == 3003)
        start_wait = time.time()
        while not is_ready:
            pythoncom.PumpWaitingMessages()
            time.sleep(0.05)
            if time.time() - start_wait > 20:
                print("連線報價伺服器逾時。")
                return

        # 依序下載各時間區間
        for start_date, end_date in DATE_RANGES:
            chunk_rows = []
            last_recv_time = time.time()
            print(f"\n開始下載 {SYMBOL} ({start_date} ~ {end_date}) 歷史 K 線...")

            n_req = skQ.SKQuoteLib_RequestKLineAMByDate(
                SYMBOL, KLINE_TYPE, 1, TRADE_SESSION, start_date, end_date, MINUTE_NUMBER
            )
            if n_req != 0:
                msg = skC.SKCenterLib_GetReturnCodeMessage(n_req)
                print(f"區間 {start_date}~{end_date} 請求略過，回傳碼: {n_req} ({msg})")
                continue

            while True:
                pythoncom.PumpWaitingMessages()
                time.sleep(0.02)
                if len(chunk_rows) > 0 and (time.time() - last_recv_time > 2.0):
                    print(f"此區間接收完成，共 {len(chunk_rows)} 筆。")
                    all_rows.extend(chunk_rows)
                    break
                if len(chunk_rows) == 0 and (time.time() - last_recv_time > 8.0):
                    print(f"此區間無回傳資料（可能超過主機 1 分 K 保留期限）。")
                    break
    finally:
        skQ.SKQuoteLib_LeaveMonitor()

    if all_rows:
        # 依時間欄位去重並排序
        unique_map = {row[0]: row for row in all_rows if len(row) >= 6}
        sorted_rows = [unique_map[k] for k in sorted(unique_map.keys())]

        with open(CSV_PATH, "w", newline="", encoding="utf-8-sig") as f:
            writer = csv.writer(f)
            writer.writerow(["時間", "開盤", "最高", "最低", "收盤", "成交量"])
            writer.writerows(sorted_rows)
        print(f"\n全部下載完成！去重後共 {len(sorted_rows)} 筆 K 線，已儲存至 {CSV_PATH}")
    else:
        print("\n未下載到任何 K 線資料。")


if __name__ == "__main__":
    main()