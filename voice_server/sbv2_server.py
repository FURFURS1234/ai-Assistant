# SPDX-License-Identifier: AGPL-3.0-only
# 這個檔案使用 Style-Bert-VITS2（AGPL-3.0）的程式庫，因此採用 AGPL-3.0，見 voice_server/LICENSE。
"""Style-Bert-VITS2 語音伺服器（含測試頁面與可調參數）。

放在 Style-Bert-VITS2 資料夾的最上層（和 initialize.py 同一層），在它的 venv 裡執行:
    python sbv2_server.py
測試頁: http://127.0.0.1:9881/
API:    GET /tts?text=...&expr=f01      ← web_amadeus.py 用的介面（和之前相同）
        可選參數 model, file, style, style_weight, speed, sdp_ratio, noise, noisew,
        pitch, intonation, speaker_id, language, line_split, split_interval,
        assist_text, assist_weight

模型放在 model_assets\\<模型名稱>\\ 底下（需要 config.json、*.safetensors、style_vectors.npy）。
"""
import inspect
import io
import os
import re
import sys
import threading
import time
from pathlib import Path

BASE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BASE)

import torch
from flask import Flask, Response, jsonify, request
from scipy.io import wavfile

from style_bert_vits2.constants import Languages
from style_bert_vits2.nlp import bert_models
from style_bert_vits2.tts_model import TTSModelHolder

try:
    from style_bert_vits2 import constants as C
except Exception:  # pragma: no cover
    C = None

# ================= 設定區 =================
PORT = 9881
MODEL_ROOT = os.path.join(BASE, "model_assets")
DEFAULT_MODEL = os.environ.get("SBV2_MODEL", "kurisu")   # 網站預設用的模型；找不到時用資料夾裡的第一個
DEFAULT_LANGUAGE = "JP"                               # JP / EN / ZH
WARMUP = True

# 每種表情用哪種「風格」(給 web_amadeus.py 用)。模型沒有該風格時會用 Neutral。可自行調整。
STYLE_BY_EXPR = {
    "f01": "Neutral",     # 平靜
    "f02": "Emotional",   # 傲嬌/生氣（情緒滿出來）
    "f03": "Neutral",     # 害羞/高興（資料裡沒有明顯的開心群，先用平均）
    "f04": "Explain",     # 認真思考／說明
}
STYLE_WEIGHT_BY_EXPR = 5.0
# 是否讓「表情／情緒」影響語氣。False＝web_amadeus 送來的請求（有帶 expr）一律用 Neutral，不套 Emotional／Worried 等風格。
# 測試頁沒有帶 expr，所以測試頁自己選的風格不受影響。想恢復情緒語氣就改成 True。
USE_EMOTION = False

BERT_NAMES = {
    Languages.JP: "ku-nlp/deberta-v2-large-japanese-char-wwm",
    Languages.EN: "microsoft/deberta-v3-large",
    Languages.ZH: "hfl/chinese-roberta-wwm-ext-large",
}
LANG_CHOICES = {"JP": "日文", "ZH": "中文", "EN": "英文"}
# ==========================================


def _d(name, fallback):
    return getattr(C, name, fallback) if C else fallback


DEFAULTS = {
    "style_weight": _d("DEFAULT_STYLE_WEIGHT", 5.0),
    "sdp_ratio": _d("DEFAULT_SDP_RATIO", 0.2),
    "noise": _d("DEFAULT_NOISE", 0.6),
    "noisew": _d("DEFAULT_NOISEW", 0.8),
    "split_interval": _d("DEFAULT_SPLIT_INTERVAL", 0.5),
    "assist_weight": _d("DEFAULT_ASSIST_TEXT_WEIGHT", 1.0),
}

app = Flask(__name__)
app.json.sort_keys = False   # 保持選單順序（日文在最前面）
gpu_lock = threading.Lock()
device = "cuda" if torch.cuda.is_available() else "cpu"
print(f"使用裝置: {device}")

_bert_loaded = set()


def _bert_source(lang):
    """有本地資料夾（bert/<名稱>）就讀本地的：換電腦、沒網路也能用；沒有才用 Hugging Face 名稱下載。"""
    name = BERT_NAMES[lang]
    local = os.path.join(BASE, "bert", name.split("/")[-1])
    if os.path.isfile(os.path.join(local, "config.json")) and any(
            os.path.isfile(os.path.join(local, f)) for f in ("pytorch_model.bin", "model.safetensors")):
        return local
    return name


def ensure_bert(lang):
    """第一次用到某語言時才載入它的 BERT（日文啟動時就載入）。"""
    if lang in _bert_loaded:
        return
    name = _bert_source(lang)
    print(f"載入 {lang.name} 的 BERT: {name}" + ("" if os.path.isdir(name) else "（第一次會下載）"))
    bert_models.load_model(lang, name)
    bert_models.load_tokenizer(lang, name)
    _bert_loaded.add(lang)


ensure_bert(Languages.JP)
_h_params = set(inspect.signature(TTSModelHolder.__init__).parameters)
_h_kwargs = {}
if "onnx_providers" in _h_params:      # 新版必填；我們只用 PyTorch 模型（.safetensors），所以給 CPU 即可
    _h_kwargs["onnx_providers"] = ["CPUExecutionProvider"]
if "ignore_onnx" in _h_params:
    _h_kwargs["ignore_onnx"] = True
holder = TTSModelHolder(Path(MODEL_ROOT), device, **_h_kwargs)


def _step_key(name):
    """檔名裡的訓練步數（例如 kurisu_e30_s29670.safetensors → 29670），沒有就當 0。"""
    m = re.search(r"_s(\d+)", name)
    return int(m.group(1)) if m else 0


def model_table():
    """{模型名: {files, styles, speakers}}"""
    table = {}
    for info in holder.models_info:
        table[info.name] = {
            "files": sorted((os.path.basename(str(f)) for f in info.files), key=_step_key, reverse=True),  # 步數最大的排最前面＝預設
            "styles": list(info.styles),
            "speakers": list(info.speakers),
        }
    return table


if not model_table():
    raise SystemExit(f"在 {MODEL_ROOT} 找不到任何模型。\n"
                     "請先執行 python initialize.py 下載預設模型，或把模型資料夾放進 model_assets。")


def get_model(name, file):
    table = model_table()
    if not name or name not in table:
        name = DEFAULT_MODEL if DEFAULT_MODEL in table else next(iter(table))
    files = table[name]["files"]
    if not file or file not in files:
        file = files[0]
    path = next(str(f) for f in holder.model_files_dict[name] if os.path.basename(str(f)) == file)
    m = holder.get_model(name, path)
    m.load()
    return name, file, m


_infer_params = None


def synthesize(text, opts):
    """回傳 (wav 位元組, 生成秒數, 音訊秒數, 峰值顯存 GB)"""
    global _infer_params
    lang = Languages[opts["language"]]
    with gpu_lock:
        ensure_bert(lang)
        name, file, m = get_model(opts["model"], opts["file"])
        style = opts["style"] if opts["style"] in m.style2id else next(iter(m.style2id))
        kwargs = dict(
            text=text, language=lang, speaker_id=opts["speaker_id"],
            sdp_ratio=opts["sdp_ratio"], noise=opts["noise"], noise_w=opts["noisew"],
            length=1.0 / max(opts["speed"], 0.1),
            line_split=opts["line_split"], split_interval=opts["split_interval"],
            style=style, style_weight=opts["style_weight"],
            use_assist_text=bool(opts["assist_text"]), assist_text=opts["assist_text"] or None,
            assist_text_weight=opts["assist_weight"],
            pitch_scale=opts["pitch"], intonation_scale=opts["intonation"],
        )
        if _infer_params is None:
            _infer_params = set(inspect.signature(m.infer).parameters)
        kwargs = {k: v for k, v in kwargs.items() if k in _infer_params}   # 舊版沒有的參數就略過

        if device == "cuda":
            torch.cuda.reset_peak_memory_stats()
            torch.cuda.synchronize()
        t0 = time.perf_counter()
        sr, audio = m.infer(**kwargs)
        if device == "cuda":
            torch.cuda.synchronize()
        gen_s = time.perf_counter() - t0
        peak = torch.cuda.max_memory_allocated() / 1024 ** 3 if device == "cuda" else 0.0
    buf = io.BytesIO()
    wavfile.write(buf, sr, audio)
    return buf.getvalue(), gen_s, len(audio) / sr, peak


def parse_opts(args):
    def f(key, default):
        try:
            return float(args.get(key, default))
        except (TypeError, ValueError):
            return float(default)

    def b(key, default=False):
        v = args.get(key)
        return default if v is None else str(v).lower() in ("1", "true", "on", "yes")

    expr = args.get("expr")
    if not USE_EMOTION and expr is not None:
        style = "Neutral"        # 來自 web_amadeus：不管它指定什麼風格，都用平靜的 Neutral
    else:
        style = args.get("style") or STYLE_BY_EXPR.get(expr, "Neutral")
    lang = (args.get("language") or DEFAULT_LANGUAGE).upper()
    if lang not in LANG_CHOICES:
        lang = DEFAULT_LANGUAGE
    return {
        "model": args.get("model") or "", "file": args.get("file") or "",
        "style": style,
        "style_weight": f("style_weight", DEFAULTS["style_weight"]),
        "speed": f("speed", 1.0),
        "sdp_ratio": f("sdp_ratio", DEFAULTS["sdp_ratio"]),
        "noise": f("noise", DEFAULTS["noise"]),
        "noisew": f("noisew", DEFAULTS["noisew"]),
        "pitch": f("pitch", 1.0), "intonation": f("intonation", 1.0),
        "speaker_id": int(f("speaker_id", 0)),
        "language": lang,
        "line_split": b("line_split"), "split_interval": f("split_interval", DEFAULTS["split_interval"]),
        "assist_text": (args.get("assist_text") or "").strip(),
        "assist_weight": f("assist_weight", DEFAULTS["assist_weight"]),
    }


@app.route("/api/models")
def api_models():
    return jsonify({"models": model_table(), "defaults": DEFAULTS, "languages": LANG_CHOICES,
                    "default_model": DEFAULT_MODEL, "default_language": DEFAULT_LANGUAGE, "device": device})


@app.route("/tts")
def tts():
    text = (request.args.get("text") or "").strip()
    if not text:
        return "empty text", 400
    opts = parse_opts(request.args)
    try:
        wav, gen_s, audio_s, peak = synthesize(text, opts)
    except Exception as e:
        import traceback
        traceback.print_exc()
        return f"TTS failed: {e}", 500
    print(f"[tts] {len(text)}字 | {opts['style']} | 生成 {gen_s:.2f}s | 音訊 {audio_s:.2f}s | 倍速 {audio_s / max(gen_s, 1e-6):.2f}x")
    resp = Response(wav, mimetype="audio/wav")
    resp.headers["X-Gen-Seconds"] = f"{gen_s:.3f}"
    resp.headers["X-Audio-Seconds"] = f"{audio_s:.3f}"
    resp.headers["X-Peak-VRAM-GB"] = f"{peak:.2f}"
    return resp


if WARMUP:
    try:
        print("暖機中...")
        _, g, a, _ = synthesize("こんにちは。", parse_opts({}))
        print(f"暖機完成（{g:.1f} 秒，{a:.1f} 秒的音訊）")
    except Exception as e:
        print(f"[警告] 暖機失敗，不影響使用: {e}")


TEST_PAGE = r"""<!DOCTYPE html>
<html lang="zh-TW">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Style-Bert-VITS2 測試</title>
<style>
  :root { color-scheme: dark; --bg:#0f1117; --panel:#181b24; --line:#2a2f3d; --text:#e6e9f0; --muted:#8b93a7; --accent:#6c5ce7; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font-family:"Noto Sans TC","Microsoft JhengHei",system-ui,sans-serif; }
  main { max-width:760px; margin:0 auto; padding:24px 16px 48px; }
  h1 { font-size:22px; margin:0 0 4px; }
  .sub { color:var(--muted); font-size:14px; margin:0 0 20px; }
  .card { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:14px; margin-bottom:14px; }
  label { display:block; font-size:13px; color:var(--muted); margin-bottom:6px; }
  textarea, select, input[type=text] { width:100%; background:#0f1117; color:var(--text); border:1px solid var(--line); border-radius:8px; padding:10px; font:inherit; }
  textarea { min-height:110px; resize:vertical; }
  .row { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
  .row3 { display:grid; grid-template-columns:1fr 1fr 1fr; gap:12px; }
  .count { text-align:right; font-size:12px; color:var(--muted); margin-top:4px; }
  button.main { width:100%; padding:13px; border:none; border-radius:10px; background:var(--accent); color:#fff; font:600 16px inherit; cursor:pointer; }
  button:disabled { opacity:.5; cursor:wait; }
  audio { width:100%; margin-top:4px; }
  .sl { margin-bottom:12px; }
  .sl .top { display:flex; justify-content:space-between; font-size:13px; color:var(--muted); }
  .sl .top b { color:var(--text); font-weight:600; }
  .sl input[type=range] { width:100%; accent-color:var(--accent); }
  .hint { font-size:12px; color:var(--muted); margin:0; }
  .stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(130px,1fr)); gap:10px; }
  .stat { background:#0f1117; border:1px solid var(--line); border-radius:8px; padding:10px; }
  .stat b { display:block; font-size:20px; margin-top:2px; }
  .stat span { font-size:12px; color:var(--muted); }
  #status { font-size:14px; color:var(--muted); min-height:20px; margin:8px 0 0; }
  #status.err { color:#ff7675; white-space:pre-wrap; }
  details summary { cursor:pointer; color:var(--muted); font-size:14px; }
  .small { width:auto !important; padding:6px 10px !important; background:#0f1117; border:1px solid var(--line); color:var(--text); border-radius:8px; font:13px inherit; cursor:pointer; margin-top:8px; }
  .examples button { width:auto; display:inline-block; margin:0 6px 6px 0; padding:6px 10px; background:#0f1117; border:1px solid var(--line); color:var(--text); border-radius:8px; font:14px inherit; cursor:pointer; }
  @media (max-width:560px){ .row,.row3{grid-template-columns:1fr;} }
</style>
</head>
<body>
<main>
  <h1>Style-Bert-VITS2 測試</h1>
  <p class="sub">輸入文字、選模型與風格、調整參數，看生成速度與顯存。這個頁面只在你的電腦上執行。</p>

  <div class="card">
    <label for="text">文字</label>
    <textarea id="text">仮説を立てたなら、まずは検証しなさい。話はそれからよ。</textarea>
    <div class="count"><span id="count">0</span> 字</div>
  </div>

  <div class="card">
    <div class="row3">
      <div><label for="model">模型</label><select id="model"></select></div>
      <div><label for="file">模型檔（訓練步數）</label><select id="file"></select></div>
      <div><label for="lang">語言</label><select id="lang"></select></div>
    </div>
    <div class="row" style="margin-top:12px">
      <div><label for="style">風格（情緒）</label><select id="style"></select></div>
      <div><label for="speaker">說話者</label><select id="speaker"></select></div>
    </div>
  </div>

  <div class="card" id="sliders"></div>

  <div class="card">
    <details>
      <summary>進階：長文切句、輔助文字</summary>
      <div style="margin-top:12px">
        <label><input type="checkbox" id="line_split"> 依換行切句（長文建議開，每句獨立生成）</label>
        <div class="sl" id="sl-split"></div>
        <label for="assist">輔助文字（用一句帶情緒的話引導語氣，留空＝不用）</label>
        <input type="text" id="assist" placeholder="例如：えっ、本当に？嬉しい！">
        <div class="sl" style="margin-top:12px" id="sl-assist"></div>
      </div>
    </details>
  </div>

  <button class="main" id="go">生成語音</button>
  <p id="status"></p>

  <div class="card">
    <label>生成結果</label>
    <audio id="player" controls></audio>
  </div>

  <div class="card">
    <label>速度</label>
    <div class="stats">
      <div class="stat"><span>音訊長度</span><b id="s-audio">–</b></div>
      <div class="stat"><span>生成時間</span><b id="s-gen">–</b></div>
      <div class="stat"><span>倍速（越大越快）</span><b id="s-rtf">–</b></div>
      <div class="stat"><span>含傳輸總時間</span><b id="s-total">–</b></div>
      <div class="stat"><span>峰值顯存</span><b id="s-vram">–</b></div>
    </div>
    <p class="hint" style="margin-top:10px">倍速大於 1 代表生成比播放還快。第一次用某個模型或語言會較慢（要載入）。</p>
  </div>

  <div class="card examples">
    <label>範例</label>
    <button data-l="JP">私はアマデウス。よろしくね。</button>
    <button data-l="JP">もしもし、岡部？今どこにいるの？</button>
    <button data-l="ZH">这个实验的结果，我们必须先验证再下结论。</button>
    <button data-l="EN">Science is built on questions, not certainty.</button>
  </div>
</main>

<script>
const $ = id => document.getElementById(id);
let DATA = null;

// 滑桿定義: key, 標籤, 最小, 最大, 步進, 預設(之後會用伺服器預設值覆蓋), 說明
const SLIDERS = [
  ['style_weight', '風格強度', 0, 20, 0.5, 5, '越大越有該情緒，太大會失真'],
  ['speed', '語速', 0.5, 2, 0.05, 1, '1 = 正常，越大越快'],
  ['sdp_ratio', '語調起伏（SDP 比例）', 0, 1, 0.05, 0.2, '越大越有抑揚，但可能不穩'],
  ['noise', '音色隨機度（noise）', 0, 1.5, 0.05, 0.6, '越大每次聽起來越不同'],
  ['noisew', '音節長度隨機度（noise_w）', 0, 1.5, 0.05, 0.8, '越大節奏越不規則'],
  ['pitch', '音高', 0.7, 1.3, 0.01, 1, '1 = 原本，只在新版模型有效'],
  ['intonation', '抑揚（語調幅度）', 0, 2, 0.05, 1, '0 接近平板，1 = 原本，只在新版模型有效'],
];
const EXTRA = [
  ['split_interval', '句間停頓（秒）', 0, 2, 0.1, 0.5, '', 'sl-split'],
  ['assist_weight', '輔助文字強度', 0, 1, 0.05, 1, '', 'sl-assist'],
];
const sliderEls = {};

function makeSlider(def, parent) {
  const [key, label, min, max, step, dflt, hint] = def;
  const wrap = document.createElement('div'); wrap.className = 'sl';
  wrap.innerHTML = `<div class="top"><span>${label}</span><b id="v-${key}"></b></div>
    <input type="range" id="r-${key}" min="${min}" max="${max}" step="${step}" value="${dflt}">` +
    (hint ? `<p class="hint">${hint}</p>` : '');
  parent.appendChild(wrap);
  const r = wrap.querySelector('input'), v = wrap.querySelector('b');
  const upd = () => { v.textContent = (+r.value).toFixed(2).replace(/\.?0+$/, ''); };
  r.addEventListener('input', upd); r._dflt = dflt; r._upd = upd; upd();
  sliderEls[key] = r;
}
function resetSliders() {
  for (const k in sliderEls) { sliderEls[k].value = sliderEls[k]._dflt; sliderEls[k]._upd(); }
}

function fillSelect(sel, items, keep) {
  const old = sel.value;
  sel.innerHTML = '';
  items.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); });
  if (keep && items.some(i => i[0] === old)) sel.value = old;
}

function onModelChange() {
  const m = DATA.models[$('model').value];
  fillSelect($('file'), m.files.map(f => [f, f]));
  fillSelect($('style'), m.styles.map(s => [s, s]));
  fillSelect($('speaker'), m.speakers.map((s, i) => [i, `${i}: ${s}`]));
}

async function init() {
  const res = await fetch('/api/models');
  DATA = await res.json();
  const d = DATA.defaults;
  SLIDERS.forEach(s => { if (d[s[0]] !== undefined) s[5] = d[s[0]]; });
  EXTRA.forEach(s => { if (d[s[0]] !== undefined) s[5] = d[s[0]]; });
  SLIDERS.forEach(s => makeSlider(s, $('sliders')));
  EXTRA.forEach(s => makeSlider(s, $(s[7])));
  const rb = document.createElement('button'); rb.className = 'small'; rb.textContent = '恢復預設值';
  rb.onclick = resetSliders; $('sliders').appendChild(rb);

  fillSelect($('model'), Object.keys(DATA.models).map(n => [n, n]));
  if (DATA.default_model && DATA.models[DATA.default_model]) $('model').value = DATA.default_model;
  fillSelect($('lang'), Object.entries(DATA.languages));
  $('lang').value = DATA.default_language;
  $('model').addEventListener('change', onModelChange);
  onModelChange();
}

const text = $('text'), btn = $('go'), statusEl = $('status'), player = $('player');
function updateCount() { $('count').textContent = text.value.length; }
text.addEventListener('input', updateCount); updateCount();
document.querySelectorAll('.examples button').forEach(b => b.addEventListener('click', () => {
  text.value = b.textContent; $('lang').value = b.dataset.l; updateCount();
}));
function setStatus(msg, isErr) { statusEl.textContent = msg; statusEl.className = isErr ? 'err' : ''; }

async function generate() {
  const t = text.value.trim();
  if (!t) { setStatus('請先輸入文字', true); return; }
  btn.disabled = true; setStatus('生成中…（第一次用某個模型或語言會較慢）');
  const t0 = performance.now();
  try {
    const p = new URLSearchParams({
      text: t, model: $('model').value, file: $('file').value, style: $('style').value,
      speaker_id: $('speaker').value, language: $('lang').value,
      line_split: $('line_split').checked ? '1' : '0', assist_text: $('assist').value,
    });
    for (const k in sliderEls) p.set(k, sliderEls[k].value);
    const res = await fetch('/tts?' + p.toString());
    if (!res.ok) throw new Error(await res.text() || ('HTTP ' + res.status));
    const blob = await res.blob();
    const total = (performance.now() - t0) / 1000;
    const gen = parseFloat(res.headers.get('X-Gen-Seconds'));
    const audio = parseFloat(res.headers.get('X-Audio-Seconds'));
    const vram = parseFloat(res.headers.get('X-Peak-VRAM-GB'));
    $('s-audio').textContent = audio.toFixed(1) + ' 秒';
    $('s-gen').textContent = gen.toFixed(2) + ' 秒';
    $('s-rtf').textContent = (audio / gen).toFixed(2) + ' x';
    $('s-total').textContent = total.toFixed(2) + ' 秒';
    $('s-vram').textContent = vram > 0 ? vram.toFixed(1) + ' GB' : '–';
    if (player.src) URL.revokeObjectURL(player.src);
    player.src = URL.createObjectURL(blob);
    player.play().catch(() => {});
    setStatus('完成');
  } catch (e) {
    setStatus('失敗：' + e.message, true);
  } finally { btn.disabled = false; }
}
btn.addEventListener('click', generate);
text.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) generate(); });
init().catch(e => setStatus('無法讀取模型清單：' + e.message, true));
</script>
</body>
</html>
"""


@app.route("/")
def index():
    return Response(TEST_PAGE, mimetype="text/html")


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=PORT, debug=False, threaded=True)
