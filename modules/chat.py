"""和 Gemini 對話的路由：/api/chat、一起看影片（/api/watch/*）。"""
import re
import base64

import requests
from flask import request, jsonify, Blueprint
from google.genai import types

from .memory import ask_gemini
from .reply import parse_reply, response_text
from .stock_watch import STOCK_SYMBOL_RE, parse_chart_arg, stock_context
from .video import WATCH, fetch_transcript, fmt_time, video_part, watch_context, window_text

bp = Blueprint("chat", __name__)


@bp.route("/api/watch/load", methods=["POST"])
def api_watch_load():
    vid = (request.json or {}).get("video_id", "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid or ""):
        return jsonify({"error": "影片代碼不正確"}), 400

    title = "YouTube 影片"
    try:
        r = requests.get("https://www.youtube.com/oembed",
                         params={"url": f"https://www.youtube.com/watch?v={vid}", "format": "json"}, timeout=6)
        if r.ok:
            title = r.json().get("title", title)
    except Exception:
        pass

    lines, err = fetch_transcript(vid)
    if lines:
        source, note = "transcript", f"已取得字幕（{len(lines)} 行），她會跟著內容回應。"
    elif err == "missing_lib":
        source, note = "video", "尚未安裝 youtube-transcript-api（pip install youtube-transcript-api），目前改用直接看影片的方式，速度較慢、也較耗額度。"
    else:
        source, note = "video", "這部影片取不到字幕，改用直接看影片的方式（只支援公開影片，速度較慢）。"
    WATCH.update({"video_id": vid, "title": title, "lines": lines or [], "source": source})
    return jsonify({"title": title, "source": source, "note": note})

@bp.route("/api/watch/react", methods=["POST"])
def api_watch_react():
    d = request.json or {}
    if not WATCH.get("video_id"):
        return jsonify({"error": "尚未載入影片"}), 400
    mode = d.get("mode", "live")
    t = float(d.get("t", 0))
    a = float(d.get("since", max(0, t - 30)))
    ended = bool(d.get("ended"))
    title = WATCH["title"]
    head = f"[一起看影片中｜《{title}》｜目前播放到 {fmt_time(t)}]"
    fmt = "格式照舊（[EXPR:] 日文 中文）。"

    if mode == "start":
        message = (f"[岡部找你一起看影片《{title}》，現在要開始了]\n"
                   f"請以 Amadeus 的身分，帶著好奇心說一句簡短的開場白（一到兩句），{fmt}")
    else:
        use_text = WATCH["source"] == "transcript"
        if use_text:
            limit = 1200 if mode == "live" else 3500
            text = window_text(WATCH["lines"], a, t, limit)
            if mode == "live" and len(text) < 15:
                return jsonify({"skip": True})        # 這段只有音樂或沉默
            material = f"這段的字幕（{fmt_time(a)}～{fmt_time(t)}）：{text or '（沒有字幕）'}"
        else:
            material = f"請看附上的影片片段（{fmt_time(a)}～{fmt_time(t)}）。"

        if mode == "live":
            prompt = (f"{head}\n{material}\n\n請以 Amadeus 的身分，像坐在旁邊一起看影片的朋友，帶著好奇心針對剛剛的內容自然地插一句話"
                      f"（驚訝、吐槽、感想或一個小問題都可以），最多兩句、要簡短，{fmt}如果這段沒有值得說的（例如只是音樂或沉默），只回覆 [SKIP]。")
        else:
            tail = "影片剛剛播完了。" if ended else "岡部剛才專心看完這一段，現在專心時間結束了。"
            prompt = (f"{head}\n{tail}\n{material}\n\n請以 Amadeus 的身分，帶著好奇心聊聊你對這段內容的想法"
                      f"（可以吐槽、提問或補充），三到五句以內，最後自然地邀請岡部回應，{fmt}")
        if use_text:
            message = prompt
        else:
            try:
                clip_a = max(a, t - 120) if mode == "recap" else max(a, t - 45)
                message = [video_part(WATCH["video_id"], clip_a, t), prompt]
            except Exception as e:
                return jsonify({"error": f"無法讀取影片內容: {e}"}), 500

    if mode == "start":
        note = f"（開始一起看《{title}》）"
    elif mode == "live":
        note = f"（一起看《{title}》，{fmt_time(t)}）"
    else:
        note = f"（一起看《{title}》，聊聊 {fmt_time(a)}～{fmt_time(t)} 的內容）"
    response, err = ask_gemini(message, user_note=note, kind="watch", compact=(mode == "live"), user_text=title)
    if err:
        return jsonify({"error": err}), 500
    raw = response_text(response)
    if mode == "live" and "[SKIP]" in raw.upper():
        return jsonify({"skip": True})
    if not raw:
        return jsonify({"skip": True})
    reply_html, queue_data = parse_reply(raw)
    return jsonify({"reply": reply_html, "queue": queue_data})

@bp.route("/api/chat", methods=["POST"])
def api_chat():
    data = request.json or {}
    user_input = data.get("text", "")
    image_data_b64 = data.get("image", None)
    watch_info = data.get("watch")

    prompt_text = user_input
    if watch_info and WATCH.get("video_id"):
        prompt_text = watch_context(float(watch_info.get("t", 0))) + "\n" + user_input
    if data.get("stock"):                       # 看盤面板開著：把目前的報價（若正在看圖表，連圖表）一起交給她
        st = data["stock"] if isinstance(data["stock"], dict) else {}
        csym = str(st.get("sym", "")).strip().upper()
        prompt_text = stock_context(csym if STOCK_SYMBOL_RE.match(csym) else None, parse_chart_arg(st)) + "\n" + prompt_text

    try:
        if image_data_b64:
            header, encoded = image_data_b64.split(",", 1)
            mime_type = header.split(":")[1].split(";")[0]
            message = [prompt_text, types.Part.from_bytes(data=base64.b64decode(encoded), mime_type=mime_type)]
        else:
            message = prompt_text
    except Exception as e:
        return jsonify({"error": f"圖片處理失敗: {e}"}), 400

    note = user_input.strip()
    if image_data_b64:
        note = (note + " " if note else "") + "[附上一張鏡頭畫面]"
    if watch_info and WATCH.get("video_id"):
        note += f"（一起看《{WATCH['title']}》，約 {fmt_time(float(watch_info.get('t', 0)))}）"
    if data.get("stock"):
        note += "（一起看盤中）"
    response, err = ask_gemini(message, user_note=note, kind="vision" if data.get("auto") else "chat", user_text=user_input)
    if err:
        return jsonify({"error": err}), 500

    reply_html, queue_data = parse_reply(response_text(response))
    return jsonify({"reply": reply_html, "queue": queue_data})
