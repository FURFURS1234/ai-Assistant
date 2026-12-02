"""
Amadeus 主程式（只負責「組裝」）：建立 Flask、掛上各功能模組、啟動背景工作。
功能本身都放在 modules/ 資料夾，一個功能一個檔案：

    modules/config.py       路徑、金鑰（讀 .env）、Gemini client
    modules/prompt.py       人格設定 system_prompt
    modules/reply.py        表情代號、Gemini 回覆解析
    modules/video.py        一起看 YouTube（字幕、時間軸）
    modules/memory.py       記憶系統  /api/memory/*
    modules/finance.py      財經快訊  /api/finance/*
    modules/chat.py         對話      /api/chat、/api/watch/*
    modules/stock_watch.py  一起看盤  /api/stock/*
    modules/skcom.py        群益 SKCOM 報價（Windows）
    modules/tts.py          語音      /api/tts
    modules/stt.py          語音辨識  /api/stt（持續聆聽用）
    modules/music.py        背景音樂  /api/music
    modules/security.py     安全：遠端登入密碼、只聽本機、擋跨站請求（設定在 .env）

網頁前端在 templates/web_amadeus.html、static/web/css、static/web/js。
執行：python web_amadeus.py
"""
import os
import sys

# 可攜版：資料夾裡有 _libs（打包時預先下載好的套件）就優先使用，不需要另外 pip install
_LIBS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_libs")
if os.path.isdir(_LIBS):
    import site
    _before = list(sys.path)
    site.addsitedir(_LIBS)                       # 會處理 .pth（pywin32 需要）
    sys.path[:] = [p for p in sys.path if p not in _before] + _before

import requests
from flask import Flask, render_template

from modules.config import VOICE_API_URL
from modules import memory, finance, stock_watch, skcom, chat, music, tts, stt   # memory 要最先載入（會初始化記憶）
from modules.memory import start_memory_worker
from modules.finance import fetch_jin10, start_finance_worker
from modules.skcom import start_skcom_auto
from modules.tts import VOICE_SAMPLES, voice_params
from modules.security import init_security, startup_report, HOST, PORT, DEBUG

app = Flask(__name__, static_folder="static")
init_security(app)     # 一定要在掛上其他功能之前：外部連線要先登入

# 新增功能時：在 modules/ 加一個檔案（裡面有 bp = Blueprint(...)），再把它加進這個清單
for _module in (music, memory, finance, chat, stock_watch, skcom, tts, stt):
    app.register_blueprint(_module.bp)


@app.route("/")
def index():
    return render_template("web_amadeus.html")


if __name__ == "__main__":
    if "--test-voices" in sys.argv:      # 產生每種表情的試聽檔：python web_amadeus.py --test-voices
        os.makedirs("tts_samples", exist_ok=True)
        okn = 0
        for expr, line in VOICE_SAMPLES.items():
            pr = voice_params(expr)
            try:
                r = requests.get(f"{VOICE_API_URL}/tts", params=dict(pr, text=line, expr=expr), timeout=(3, 120))
                if r.status_code != 200 or len(r.content) < 1000:
                    print(f"  失敗 {expr}：伺服器回應 {r.status_code} {r.text[:80]}")
                    continue
            except Exception as e:
                print(f"連不上語音伺服器 {VOICE_API_URL} - {type(e).__name__}: {e}\n請先執行 sbv2_server.py。")
                break
            open(os.path.join("tts_samples", f"{expr}.wav"), "wb").write(r.content)
            okn += 1
            print(f"  {expr:10s} 風格 {pr['style']:9s} 強度 {pr['style_weight']:<4} 語速 {pr['speed']:<4} 起伏 {pr['sdp_ratio']:<4} 音高 {pr['pitch']:<4} 抑揚 {pr['intonation']:<4} → {line}")
        print(f"\n完成 {okn}/{len(VOICE_SAMPLES)} 個。到 tts_samples 資料夾逐一播放比較，覺得某種表情不夠明顯，就在 VOICE_OVERRIDES 加那一種的數字（例如提高 style_weight）。")
        sys.exit(0)
    if "--test-tts" in sys.argv:         # 只測試語音伺服器：python web_amadeus.py --test-tts
        try:
            r = requests.get(f"{VOICE_API_URL}/tts", params={"text": "こんにちは。テストです。", "expr": "f01"}, timeout=(3, 120))
            if r.status_code == 200 and len(r.content) > 1000:
                open("tts_test.wav", "wb").write(r.content)
                print(f"成功：收到 {len(r.content) // 1024} KB 的語音（音訊 {r.headers.get('X-Audio-Seconds', '?')} 秒，生成 {r.headers.get('X-Gen-Seconds', '?')} 秒）。")
                print("已存成 tts_test.wav，可以直接播放確認聲音。")
            else:
                print("失敗：語音伺服器有回應，但不是正常的語音。狀態碼", r.status_code, r.text[:200])
        except Exception as e:
            print(f"失敗：連不上語音伺服器 {VOICE_API_URL} - {type(e).__name__}: {e}")
            print("請先在 Style-Bert-VITS2 資料夾（它的 venv 裡）執行 python sbv2_server.py，等它顯示「暖機完成」再試。")
        sys.exit(0)
    if "--test-jin10" in sys.argv:       # 只測試能不能抓到金十：python web_amadeus.py --test-jin10
        try:
            got = fetch_jin10()
            print(f"成功：金十回傳 {len(got)} 則快訊。最新 5 則：")
            for it in got[:5]:
                print(" -", it["ts"], "★" if it["important"] else " ", it["text"][:60])
        except Exception as e:
            print("失敗：", type(e).__name__, e)
        sys.exit(0)
    # 位址、除錯頁、遠端密碼都在 .env 設定（見 modules/security.py）。除錯頁預設關閉：它能在這台電腦上執行程式碼。
    # comtypes 載入 SKCOM 時會在 site-packages 產生型別檔；Werkzeug 的熱重載器
    # 會把它誤認為程式變更，造成登入／行情連線中途不斷重啟，所以 reloader 一律關閉。
    startup_report()
    start_memory_worker()
    start_finance_worker()
    start_skcom_auto()
    app.run(host=HOST, port=PORT, debug=DEBUG, use_reloader=False)
