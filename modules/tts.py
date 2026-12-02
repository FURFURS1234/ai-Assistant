"""語音設定（Style-Bert-VITS2）與 /api/tts 路由。"""
import io
import time

import requests
from flask import request, send_file, Blueprint

from .config import VOICE_API_URL

bp = Blueprint("tts", __name__)


# ================= 語音設定 =================
# 數值固定成語音測試頁的預設值（風格強度 1、語速 1、語調起伏 0.2、音色隨機度 0.6、音節長度隨機度 0.8、音高 1、抑揚 1），
# 每一句話、每種表情都用同一組，聲音最穩定。
# 只有「風格」會隨表情變：Neutral（平靜）、Emotional（情緒滿出來）、Explain（說明）、Worried（擔心）、Resigned（無奈）。
# 注意：風格強度是 1 的時候，風格之間的差別會比較細微。想讓某種表情更明顯，到 VOICE_OVERRIDES 加那一種表情的數字就好，例如
#   VOICE_OVERRIDES = {"pout": {"style_weight": 4.0}, "worried": {"style_weight": 3.0, "speed": 0.95}}
# 用 python web_amadeus.py --test-voices 可以產生每種表情的試聽檔，邊聽邊調。
VOICE_BASE = {"style_weight": 1.0, "speed": 1.0, "sdp_ratio": 0.2, "noise": 0.6, "noisew": 0.8, "pitch": 1.0, "intonation": 1.0}
VOICE_STYLE = {
    "f01": "Neutral", "smile": "Neutral", "happy": "Neutral", "wink": "Neutral", "shy": "Neutral", "curious": "Neutral",
    "excited": "Emotional", "surprised": "Emotional", "pout": "Emotional", "smug": "Emotional",
    "thinking": "Explain", "sad": "Worried", "worried": "Worried", "resigned": "Resigned",
    "f02": "Emotional", "f03": "Neutral", "f04": "Explain",      # 舊代號
}
VOICE_OVERRIDES = {}

VOICE_SAMPLES = {   # --test-voices 用的試聽句（每種表情配一句合適的話）
    "f01": "今日はいい天気ね。", "smile": "ふふ、ありがとう。", "happy": "やった！ すごく嬉しい！", "excited": "すごい！ これは大発見よ！",
    "curious": "えっ、それってどういうこと？ 気になる！", "surprised": "えっ！？ ほ、本当に？", "thinking": "うーん……それはつまり、こういうことかしら。",
    "smug": "ふふん、やっぱり私の言った通りでしょ。", "pout": "べ、別に心配してたわけじゃないんだから！", "shy": "そ、そんなに見ないでよ……恥ずかしいじゃない。",
    "sad": "そっか……ちょっと残念ね。", "worried": "大丈夫？ 無理してないかしら……。", "resigned": "はあ……もう、しょうがないわね。", "wink": "ねえ、内緒よ？",
}

def voice_params(expr):
    p = dict(VOICE_BASE)
    p["style"] = VOICE_STYLE.get(expr or "", "Neutral")
    p.update(VOICE_OVERRIDES.get(expr or "", {}))
    return p

_tts_warn = {"t": 0.0}

@bp.route("/api/tts")
def api_tts():
    text = (request.args.get("text") or "").strip()
    if not text:
        return "empty text", 400
    expr = request.args.get("expr", "")
    params = dict(voice_params(expr), text=text, expr=expr)
    try:
        r = requests.get(f"{VOICE_API_URL}/tts", params=params, timeout=(3, 120))
    except requests.exceptions.ConnectionError:
        if time.time() - _tts_warn["t"] > 30:        # 不要一直洗版
            _tts_warn["t"] = time.time()
            print(f"[語音] 連不上語音伺服器 {VOICE_API_URL}。請先在 Style-Bert-VITS2 資料夾執行 python sbv2_server.py，等它顯示暖機完成。")
        return "語音伺服器連不上", 502
    except Exception as e:
        print(f"[語音] 呼叫語音伺服器失敗: {type(e).__name__}: {e}")
        return f"語音伺服器錯誤: {e}", 502
    if r.status_code != 200:
        print(f"[語音] 語音伺服器回應 {r.status_code}: {r.text[:200]}")
        return "TTS Error", 502
    return send_file(io.BytesIO(r.content), mimetype="audio/wav")
