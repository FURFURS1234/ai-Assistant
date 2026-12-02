"""背景音樂：列出 static/music 資料夾裡的檔案。"""
import os
from urllib.parse import quote

from flask import jsonify, Blueprint

from .config import STATIC_DIR

bp = Blueprint("music", __name__)


# ================= 背景音樂 =================
MUSIC_DIR = os.path.join(STATIC_DIR, "music")
MUSIC_EXT = (".mp3", ".ogg", ".wav", ".m4a", ".flac", ".opus", ".webm")
try:
    os.makedirs(MUSIC_DIR, exist_ok=True)      # 把無版權音樂放進這個資料夾
except Exception:
    pass

@bp.route("/api/music")
def api_music():
    tracks = []
    try:
        for fn in sorted(os.listdir(MUSIC_DIR)):
            if fn.lower().endswith(MUSIC_EXT):
                tracks.append({"name": os.path.splitext(fn)[0], "url": "/static/music/" + quote(fn)})
    except Exception:
        pass
    return jsonify(tracks)
