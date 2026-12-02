"""一起看 YouTube：字幕抓取與影片時間軸上下文。"""
from google.genai import types


# ================= 一起看 YouTube =================
WATCH = {"video_id": None, "title": "", "lines": [], "source": "video"}

def fmt_time(t):
    t = int(max(0, t))
    return f"{t // 60:02d}:{t % 60:02d}"

def fetch_transcript(video_id):
    """回傳 (字幕列表, 錯誤代碼)。字幕列表每筆為 {"start": 秒, "text": 文字}"""
    try:
        from youtube_transcript_api import YouTubeTranscriptApi
    except ImportError:
        return None, "missing_lib"
    prefer = ["zh-TW", "zh-Hant", "zh", "zh-CN", "ja", "en"]
    try:
        if hasattr(YouTubeTranscriptApi, "get_transcript"):      # 舊版 (0.x)
            try:
                data = YouTubeTranscriptApi.get_transcript(video_id, languages=prefer)
            except Exception:
                data = next(iter(YouTubeTranscriptApi.list_transcripts(video_id))).fetch()
            return [{"start": float(d["start"]), "text": d["text"]} for d in data], None
        api = YouTubeTranscriptApi()                              # 新版 (1.x)
        try:
            fetched = api.fetch(video_id, languages=prefer)
        except Exception:
            fetched = next(iter(api.list(video_id))).fetch()
        return [{"start": float(s.start), "text": s.text} for s in fetched], None
    except Exception as e:
        print(f"[字幕] 取得失敗: {e}")
        return None, str(e)[:200]

def window_text(lines, a, b, limit=1200):
    text = " ".join(l["text"].replace("\n", " ") for l in lines if a <= l["start"] <= b).strip()
    if len(text) > limit:
        head = text[: limit // 3]
        tail = text[-(limit - limit // 3):]
        text = head + " …(中略)… " + tail
    return text

def video_part(video_id, a, b):
    """沒有字幕時的備案：直接把影片片段交給 Gemini 看"""
    return types.Part(
        file_data=types.FileData(file_uri=f"https://www.youtube.com/watch?v={video_id}"),
        video_metadata=types.VideoMetadata(start_offset=f"{int(a)}s", end_offset=f"{int(max(b, a + 5))}s"),
    )

def watch_context(t):
    ctx = f"[一起看影片中｜《{WATCH['title']}》｜目前播放到 {fmt_time(t)}"
    if WATCH["source"] == "transcript":
        text = window_text(WATCH["lines"], t - 60, t, 800)
        if text:
            ctx += f"｜最近一分鐘的字幕：{text}"
    return ctx + "]"
