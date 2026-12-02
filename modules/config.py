"""設定：路徑、金鑰（從環境變數或 .env 讀取）、Gemini client。"""
import os
import re

from google import genai


BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # 專案根目錄（web_amadeus.py 所在的資料夾）
STATIC_DIR = os.path.join(BASE_DIR, "static")


def _load_dotenv(path):
    """讀取專案根目錄的 .env（KEY=VALUE，每行一個）。已經存在的環境變數不會被蓋掉。不需要額外安裝套件。"""
    if not os.path.isfile(path):
        return
    with open(path, encoding="utf-8-sig") as f:
        for raw in f:
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, val = line.partition("=")
            key, val = key.strip(), val.strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
                val = val[1:-1]
            elif val.startswith("#"):              # KEY=   # 只有說明，沒有值
                val = ""
            else:                                    # KEY=value   # 行尾說明（# 前面要有空白，密碼裡的 # 不受影響）
                val = re.split(r"\s+#", val, maxsplit=1)[0]
            if key and key not in os.environ:
                os.environ[key] = val


_load_dotenv(os.path.join(BASE_DIR, ".env"))

# ================= 設定區 =================
# 金鑰不要寫在程式裡（會被上傳到 GitHub）。請放在 .env 檔（參考 .env.example）或系統環境變數。
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
if not GEMINI_API_KEY:
    raise SystemExit("找不到 GEMINI_API_KEY。請把 .env.example 複製成 .env，填入你的 Gemini API 金鑰後再執行。")
# 語音：Style-Bert-VITS2（在它的資料夾執行 python sbv2_server.py，預設埠 9881）
VOICE_API_URL = os.environ.get("VOICE_API_URL") or "http://127.0.0.1:9881"
# ==========================================

client = genai.Client(api_key=GEMINI_API_KEY)
