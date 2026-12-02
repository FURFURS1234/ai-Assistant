"""財經快訊（金十數據）：抓取、判斷、她主動提醒，以及 /api/finance/* 路由。"""
import os
import re
import time
import threading
import json
import random
import html as html_lib
from datetime import datetime, timedelta, timezone

import requests
from flask import request, jsonify, Blueprint

from .memory import MEM_DIR, TRANSCRIPT_FILE, ask_gemini, bigrams, history, iso, mem_lock, memory, new_id, norm, now_dt, parse_iso, restore_history, transcript_read, zh_of
from .reply import parse_reply, response_text
from .stock_watch import STOCK
from .utils import clean_text

bp = Blueprint("finance", __name__)


# ================= 財經快訊（金十數據）=================
# 她定時看金十數據的快訊，只在「總體經濟的重大消息」或「和你關注的商品直接相關」時才開口。
# 快訊與她說過的財經話只保留 FINANCE_TTL_DAYS 天，到期自動刪除（包含對話紀錄裡的財經對話）。
# 注意：金十沒有公開的官方介面。這裡用的是金十網頁自己用的快訊介面（RSSHub 等開源專案也是這樣取得），
# 它隨時可能改版或阻擋。請只作個人、低頻率使用，並自行留意金十的使用條款。
# 如果之後失效，到「財經」面板的設定頁看錯誤訊息，必要時改下面的 JIN10_APP_ID。
FINANCE_FILE = os.path.join(MEM_DIR, "finance.json")
FINANCE_VERSION = 1
FINANCE_TTL_DAYS = 10          # 快訊與財經對話保留幾天
FINANCE_POLL_SECS = 60         # 多久看一次金十
ALERT_COOLDOWN_SECS = 180      # 兩次主動提醒之間至少隔多久
ALERT_MAX_AGE_SECS = 1200      # 超過這麼久的舊快訊只記錄，不拿來提醒
STALE_ALERT_SECS = 600         # 提醒等了這麼久還沒機會說，就只顯示文字、不出聲
CLIENT_ACTIVE_SECS = 120       # 網頁最近這麼久內有連線，才會花 AI 額度寫提醒
JIN10_URL = "https://flash-api.jin10.com/get_flash_list"
JIN10_APP_ID = "bVBF4FyRTn5NJF5n"

# 使用者可能輸入繁體，金十是簡體：比對前先統一成簡體
_T2S_PAIRS = ("黃黄 價价 國国 債债 銀银 數数 據据 經经 濟济 貿贸 關关 稅税 聯联 準准 備备 儲储 長长 銅铜 鐵铁 礦矿 氣气 農农 億亿 與与 興兴 業业 務务 會会 點点 漲涨 衝冲 擊击 創创 歷历 環环 現现 貨货 評评 論论 決决 議议 應应 該该 對对 於于 發发 佈布 開开 盤盘 產产 權权 證证 當当 時时 運运 動动 貸贷 幣币 險险 機机 構构 計计 劃划 強强 預预 減减 復复 蘇苏 縮缩 寬宽 鬆松 維维 調调 釋释 壓压 觸触 測测 製制 電电 輝辉 達达 體体 臺台 灣湾 網网 錢钱 蘋苹 亞亚 歐欧 澳澳 龍龙 廣广 東东 華华 兌兑 豐丰 買买 賣卖 戰战 協协 軍军 導导 彈弹 雙双 滬沪 倫伦 紐纽 約约 蘭兰 臨临 緊紧 無无 滿满 擴扩 張张 幣币 爾尔 離离 殖殖 烏乌 擔担 隨随 難难 況况 頭头 順顺 態态 說说 讓让 過过 還还 這这 個个 們们 裡里 後后 麼么 為为 見见 認认 識识 實实 際际 總总 單单 異异 稱称 項项 變变 優优 價价 層层 組组 織织 線线 級级 終终 結结 約约 續续 紅红 綠绿 藍蓝 慢慢 輸输 贏赢 損损 擇择 國国 圖图 達达 範范 圍围 連连 進进 遠远 選选 達达 納纳 標标 瓊琼 費费 鴻鸿 積积 緯纬 碩硕 榮荣 營营 偉伟 轉转 繼继 績绩 財财 報报 隊队 萬万 歲岁 鋼钢 鋁铝 鎳镍 鋅锌 錫锡 鉛铅 鑽钻 紙纸 糧粮 觀观 討讨 場场 銷销 閉闭 門门 間间 聞闻 問问 話话 語语 誰谁 請请 謝谢 劑剂 藥药 醫医 療疗 護护 獨独 資资 設设 雲云 習习 圓圆 號号 處处 規规 則则 條条 帶带 帳账 戶户 貴贵 勢势 領领 鮑鲍 爾尔 拋抛 彙汇 匯汇 賽赛 鎊镑 幣币 縣县 灣湾 鐘钟 蘇苏 倫伦 魯鲁 賓宾 邁迈 烏乌 駐驻 軟软 件件 協协 議议 應应 頻频 熱热 衝冲 風风 險险 轉转 維维")
_T2S = {p[0]: p[1] for p in _T2S_PAIRS.split()}
_WORD_S = {"通膨": "通胀", "升息": "加息", "殖利率": "收益率", "公債": "国债", "聯準會": "联储", "川普": "特朗普", "輝達": "英伟达",
           "台積電": "台积电", "比特幣": "比特币", "以太幣": "以太坊", "美元兌日圓": "美元兑日元", "日圓": "日元", "歐元": "欧元", "原物料": "大宗商品", "晶片": "芯片", "伺服器": "服务器", "記憶體": "内存", "軟體": "软件", "網路": "网络", "資料": "数据", "智慧": "智能", "雲端": "云端", "半導體": "半导体"}

def to_simplified(s):
    s = str(s or "")
    for k, v in _WORD_S.items():
        s = s.replace(k, v)
    return "".join(_T2S.get(ch, ch) for ch in s)

MACRO_KEYWORDS = ["美联储", "联储", "fomc", "鲍威尔", "议息", "利率决议", "加息", "降息", "利率", "通胀", "通缩", "cpi", "ppi", "pce", "非农",
                  "就业", "失业率", "初请", "gdp", "pmi", "零售销售", "消费者信心", "央行", "欧洲央行", "日本央行", "英国央行", "人民银行", "国债",
                  "美债", "收益率", "美元指数", "关税", "贸易战", "贸易协定", "财政部", "财政赤字", "债务上限", "衰退", "经济数据", "贝森特"]
STRONG_MACRO = ["非农", "cpi", "pce", "ppi", "fomc", "美联储", "议息", "利率决议", "降息", "加息", "鲍威尔", "失业率", "关税"]
PRICE_MOVE = ["大涨", "大跌", "暴涨", "暴跌", "飙升", "跳水", "突破", "跌破", "创新高", "新高", "新低", "涨超", "跌超", "拉升", "重挫", "急涨", "急跌", "闪崩", "站上", "失守"]
FINANCE_PRESETS = {
    "黃金": ["黃金", "金價", "現貨黃金", "XAU", "COMEX黃金", "倫敦金", "貴金屬", "金銀"],
    "白銀": ["白銀", "銀價", "現貨白銀", "XAG", "金銀"],
    "原油": ["原油", "油價", "WTI", "布蘭特", "Brent", "OPEC", "歐佩克", "美油", "布油"],
    "美元指數": ["美元指數", "DXY", "美元"],
    "美股": ["美股", "標普", "納指", "納斯達克", "道指", "道瓊斯"],
    "比特幣": ["比特幣", "BTC", "加密貨幣", "數字貨幣"],
    "以太幣": ["以太坊", "ETH"],
    "台股": ["台股", "台積電", "台灣加權"],
    "日圓": ["日元", "日本央行", "美元兌日元"],
    "銅": ["銅", "滬銅", "LME銅"],
    "天然氣": ["天然氣"],
    "歐元": ["歐元", "EURUSD"],
    "輝達": ["英偉達", "NVDA"],
}

finance = {}          # 注意：整個程式共用同一個 dict，重新載入時用 clear()+update()，不要改成 finance = {...}
fin_rt = {"pending": [], "seen": {}, "fail": 0, "next_fetch": 0.0, "last_alert": 0.0, "last_client_poll": 0.0, "last_purge": 0.0, "next_compose": 0.0}

def default_finance():
    return {"version": FINANCE_VERSION,
            "settings": {"enabled": False, "voice": True, "mute": False, "cards": True, "sensitivity": "normal"},
            "watchlist": [], "news": [], "alerts": [],
            "state": {"last_fetch": None, "last_ok": None, "last_error": None, "last_count": None, "news_seq": 0}}

def migrate_finance(data):
    base = default_finance()
    if not isinstance(data, dict):
        return base
    for k, v in base.items():
        if k not in data or type(data[k]) is not type(v):
            data[k] = v
    for k, v in base["settings"].items():
        data["settings"].setdefault(k, v)
    for k, v in base["state"].items():
        data["state"].setdefault(k, v)
    data["version"] = max(data.get("version", 0) if isinstance(data.get("version"), int) else 0, FINANCE_VERSION)
    return data

def load_finance():
    data = None
    try:
        if os.path.exists(FINANCE_FILE):
            with open(FINANCE_FILE, encoding="utf-8") as f:
                data = json.load(f)
    except Exception as e:
        print(f"[財經] finance.json 讀取失敗，重新開始: {e}")
    finance.clear()
    finance.update(migrate_finance(data))

def save_finance():
    with mem_lock:
        try:
            os.makedirs(MEM_DIR, exist_ok=True)
            tmp = FINANCE_FILE + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(finance, f, ensure_ascii=False, indent=1)
            os.replace(tmp, FINANCE_FILE)
        except Exception as e:
            print(f"[財經] 儲存失敗: {e}")

def finance_enabled():
    return bool(finance and finance["settings"].get("enabled"))

def watch_terms(w):
    return [t for t in (to_simplified(k).strip().lower() for k in w.get("keywords", [])) if t]

# 台股／期貨代號 → 新聞裡可能出現的說法（金十是簡體，比對前會統一轉成簡體）。
# 不在表裡的代號，會用報價來源給的名稱。想多關注某檔，直接在這裡補同義詞即可。
STOCK_ALIASES = {
    "2330": ["台積電", "TSMC"], "2317": ["鴻海", "富士康"], "2454": ["聯發科", "MediaTek"], "2303": ["聯電"], "2308": ["台達電"],
    "2382": ["廣達"], "3231": ["緯創"], "2357": ["華碩"], "2412": ["中華電"], "2881": ["富邦金"], "2882": ["國泰金"], "2891": ["中信金"],
    "3711": ["日月光"], "3008": ["大立光"], "2603": ["長榮"], "0050": ["元大台灣50", "台灣50"], "0056": ["高股息"], "00878": ["永續高股息"],
}
FUTURES_ALIASES = {
    "TX": ["台指期", "台股", "加權指數", "臺股"], "MTX": ["台指期", "台股", "加權指數", "臺股"], "TM": ["台指期", "台股", "加權指數", "臺股"],
    "UNF": ["那斯達克", "納斯達克", "納指", "NASDAQ"], "UDF": ["道瓊", "道指", "道瓊斯"], "SPF": ["標普", "S&P"], "SOF": ["費城半導體", "費半"],
}

def term_in_text(term, text):
    """英數字關鍵字要整個字比對（避免 tm 比對到 atm），中文則直接包含即可"""
    if re.fullmatch(r"[a-z0-9&.+\- ]+", term):
        return re.search(r"(?<![a-z0-9])" + re.escape(term) + r"(?![a-z0-9])", text) is not None
    return term in text

def effective_watchlist():
    """關注清單＝你的自選股（自動展開成新聞裡可能出現的說法）＋手動加的額外關鍵字（選填）"""
    out, seen_sets = [], []
    for _ in range(2):
        try:
            wl, quotes = list(STOCK["watchlist"]), dict(STOCK["quotes"])
            break
        except Exception:
            wl, quotes = [], {}
    for sym in wl:
        name = (quotes.get(sym) or {}).get("name") or ""
        root = sym if sym.isdigit() else re.sub(r"\d+$", "", sym)
        terms = []
        for t in STOCK_ALIASES.get(sym, []) + FUTURES_ALIASES.get(root, []) + ([name] if name else []) + ([sym] if sym.isdigit() and len(sym) >= 4 else []):
            if t not in terms:
                terms.append(t)
        alias_key = frozenset(to_simplified(t).lower() for t in STOCK_ALIASES.get(sym, []) + FUTURES_ALIASES.get(root, []))
        if alias_key and alias_key in seen_sets:          # 台指期、小台、微台是同一組說法，只留一個，避免重複標籤
            continue
        if alias_key:
            seen_sets.append(alias_key)
        if terms:
            out.append({"id": "s_" + sym, "name": f"{sym} {name}".strip(), "keywords": terms, "auto": True})
    return out + [dict(w, auto=False) for w in finance["watchlist"]]

def finance_hits(text):
    """回傳 (總經關鍵字, 是否強烈總經, 命中的關注商品名稱, 是否有價格劇烈變動字眼)"""
    t = to_simplified(text).lower()
    macro = [k for k in MACRO_KEYWORDS if k in t]
    strong = any(k in t for k in STRONG_MACRO)
    watch = [w["name"] for w in effective_watchlist() if any(term_in_text(term, t) for term in watch_terms(w))]
    move = any(k in t for k in PRICE_MOVE)
    return macro, strong, watch, move

def finance_relevant(text):
    """這段話是不是在聊總經或使用者關注的商品（用來決定這則對話要不要在 10 天後刪除）"""
    if not finance_enabled() or not text:
        return False
    macro, strong, watch, move = finance_hits(text)
    return bool(macro or watch)

def classify_news(item):
    macro, strong, watch, move = finance_hits(item["text"])
    imp = bool(item.get("important"))
    tags = []
    if macro and (imp or strong):
        tags.append("macro")
    if watch:
        tags.append("watch")
    sens = finance["settings"].get("sensitivity", "normal")
    if sens == "low":
        alert = imp and bool(tags)
    elif sens == "high":
        alert = bool(tags)
    else:
        alert = ("macro" in tags) or ("watch" in tags and (imp or move))
    return tags, watch, alert

# ---------- 取得金十快訊 ----------
def _strip_html(s):
    s = html_lib.unescape(re.sub(r"<[^>]+>", " ", str(s or "")))
    return re.sub(r"\s+", " ", s).strip()

def parse_jin10(payload):
    items = []
    for it in (payload.get("data") if isinstance(payload, dict) else None) or []:
        try:
            d = it.get("data") or {}
            text = _strip_html(d.get("content") or d.get("vip_title") or "")
            important = bool(it.get("important"))
            if not text and (d.get("name") or d.get("title")):      # 經濟數據公布（盡力解析，欄位名稱若不同就會被略過）
                parts = [str(d.get("country") or ""), str(d.get("name") or d.get("title"))]
                nums = [f"{lab} {d[k]}{d.get('unit') or ''}" for k, lab in (("actual", "公布值"), ("consensus", "預期"), ("previous", "前值")) if d.get(k) not in (None, "")]
                text = _strip_html(" ".join(parts) + "：" + "，".join(nums)) if nums else ""
                important = important or (int(d.get("star") or 0) >= 3)
            if not text:
                continue
            t = (it.get("time") or "").replace("T", " ")
            ts = datetime.strptime(t[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone(timedelta(hours=8)))   # 金十用北京時間
            items.append({"id": str(it.get("id")), "ts": ts.astimezone().isoformat(timespec="seconds"), "text": text[:300],
                          "important": important, "link": d.get("link") or ""})
        except Exception:
            continue
    return items

def fetch_jin10():
    r = requests.get(JIN10_URL, params={"channel": "-8200", "vip": "1"}, timeout=10,
                     headers={"x-app-id": JIN10_APP_ID, "x-version": "1.0.0", "Referer": "https://www.jin10.com/",
                              "User-Agent": "Mozilla/5.0 (compatible; AmadeusPersonal/1.0)"})
    r.raise_for_status()
    return parse_jin10(r.json())

def finance_fetch_and_store():
    """抓一次金十快訊，挑出相關的存起來。回傳 (新增幾則, 其中幾則進入提醒候選, 錯誤訊息)"""
    now = time.time()
    try:
        items, err = fetch_jin10(), None
    except Exception as e:
        items, err = None, f"{type(e).__name__}: {str(e)[:160]}"
    with mem_lock:
        st = finance["state"]
        st["last_fetch"] = iso()
        if err:
            fin_rt["fail"] += 1
            fin_rt["next_fetch"] = now + min(600, FINANCE_POLL_SECS * (2 ** fin_rt["fail"]))
            st["last_error"] = err
            save_finance()
            return 0, 0, err
        fin_rt["fail"] = 0
        fin_rt["next_fetch"] = now + FINANCE_POLL_SECS + random.uniform(-5, 5)
        st["last_ok"], st["last_error"], st["last_count"] = iso(), None, len(items)
        have = {n["id"] for n in finance["news"]}
        added = cands = 0
        cutoff = now_dt() - timedelta(seconds=ALERT_MAX_AGE_SECS)
        for it in sorted(items, key=lambda x: x["ts"]):
            if it["id"] in have or it["id"] in fin_rt["seen"]:
                continue
            fin_rt["seen"][it["id"]] = 1
            tags, watch, alert = classify_news(it)
            if not tags:
                continue
            finance["state"]["news_seq"] = int(finance["state"].get("news_seq", 0)) + 1
            finance["news"].append({"id": it["id"], "ts": it["ts"], "text": it["text"], "important": it["important"], "tags": tags, "watch": watch, "link": it["link"],
                                    "seq": finance["state"]["news_seq"], "card": bool(alert or it["important"])})
            added += 1
            if alert and (parse_iso(it["ts"]) or now_dt()) >= cutoff:
                fin_rt["pending"].append({"id": it["id"], "ts": it["ts"], "text": it["text"], "important": it["important"], "tags": tags, "watch": watch})
                cands += 1
        while len(fin_rt["seen"]) > 3000:
            fin_rt["seen"].pop(next(iter(fin_rt["seen"])))
        del fin_rt["pending"][:-8]
        save_finance()
        return added, cands, None

# ---------- 她開口提醒 ----------
def finance_compose():
    """把累積的候選快訊交給她判斷：值得說就用她的口吻說一兩句，不值得就 [SKIP]"""
    with mem_lock:
        cutoff = now_dt() - timedelta(seconds=ALERT_MAX_AGE_SECS)
        pend = [p for p in fin_rt["pending"] if (parse_iso(p["ts"]) or now_dt()) >= cutoff]
        fin_rt["pending"] = []
        if not pend:
            return None
        watching = "、".join(w["name"] for w in effective_watchlist()) or "（未設定）"
        lines = "\n".join(f"{i + 1}. {'[重要] ' if p['important'] else ''}{p['text'][:200]}（{(parse_iso(p['ts']) or now_dt()):%H:%M}）" for i, p in enumerate(pend))
    prompt = (f"[財經快訊｜金十數據｜現在 {now_dt():%H:%M}]\n岡部在看的商品：{watching}\n"
              f"以下是剛收到、系統預先篩選出來的快訊（可能有誤判）：\n{lines}\n\n"
              "請以 Amadeus 的身分判斷：這些內容是否「真的」屬於總體經濟的重大消息，或和岡部在看的商品直接相關，而且值得現在打斷他一下？\n"
              "- 值得：用一到兩句話（最多兩個情緒段落）自然地告訴他重點，說清楚發生了什麼事，可以帶一點好奇（例如想知道市場怎麼反應）。"
              "不要給買賣建議，也不要預測漲跌；如果要說可能的影響，要講明那只是你的想法。快訊是簡體中文，請用繁體中文說。\n"
              "- 不值得（誤判、瑣碎、重複，或和總經與他的關注無關）：只回覆 [SKIP]\n格式照舊（[EXPR:] 日文 中文）。")
    response, err = ask_gemini(prompt, user_note=f"（金十快訊）{pend[0]['text'][:60]}", kind="finance", compact=True, user_text=" ".join(p["text"] for p in pend))
    if err:
        with mem_lock:
            fin_rt["pending"] = (pend + fin_rt["pending"])[-8:]
            fin_rt["next_compose"] = time.time() + 60
        return None
    raw = response_text(response)
    if not raw or "[SKIP]" in raw.upper():
        return None
    with mem_lock:
        seq = max([a.get("seq", 0) for a in finance["alerts"]] + [0]) + 1
        alert = {"id": new_id("a"), "seq": seq, "ts": iso(), "headline": pend[0]["text"][:80], "news_ids": [p["id"] for p in pend], "raw": raw, "zh": zh_of(raw)}
        finance["alerts"].append(alert)
        fin_rt["last_alert"] = time.time()
        save_finance()
    return alert

def purge_expired():
    """超過 FINANCE_TTL_DAYS 的快訊、她說過的財經話，以及對話紀錄中標記為財經的對話，全部刪除"""
    cutoff = now_dt() - timedelta(days=FINANCE_TTL_DAYS)
    removed = {"news": 0, "alerts": 0, "transcript": 0}
    with mem_lock:
        for key in ("news", "alerts"):
            keep = [x for x in finance[key] if (parse_iso(x.get("ts")) or now_dt()) >= cutoff]
            removed[key] = len(finance[key]) - len(keep)
            finance[key] = keep
        if removed["news"] or removed["alerts"]:
            save_finance()
        if os.path.exists(TRANSCRIPT_FILE):
            kept, dropped = [], 0
            with open(TRANSCRIPT_FILE, encoding="utf-8", errors="replace") as f:
                for line in f:
                    try:
                        e = json.loads(line)
                    except Exception:
                        kept.append(line)
                        continue
                    if isinstance(e, dict) and e.get("fin") and (parse_iso(e.get("ts")) or now_dt()) < cutoff:
                        dropped += 1
                        continue
                    kept.append(line)
            if dropped:
                tmp = TRANSCRIPT_FILE + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    f.writelines(kept if (not kept or kept[-1].endswith("\n")) else kept[:-1] + [kept[-1] + "\n"])
                os.replace(tmp, TRANSCRIPT_FILE)
                removed["transcript"] = dropped
        fin_rt["last_purge"] = time.time()
    return removed

def finance_tick():
    """背景定時呼叫：抓快訊、清除過期資料、必要時讓她開口"""
    if time.time() - fin_rt["last_purge"] > 3600:      # 就算沒啟用，過期的資料也照樣刪
        purge_expired()
    if not finance_enabled():
        return {"ran": False}
    out = {"ran": True, "fetched": False, "alert": None}
    if time.time() >= fin_rt["next_fetch"]:
        out["fetched"] = finance_fetch_and_store()
    s = finance["settings"]
    due = (fin_rt["pending"] and not s.get("mute") and time.time() - fin_rt["last_alert"] >= ALERT_COOLDOWN_SECS
           and time.time() >= fin_rt["next_compose"] and time.time() - fin_rt["last_client_poll"] <= CLIENT_ACTIVE_SECS)
    if due:
        out["alert"] = finance_compose()
    return out

def finance_worker():
    while True:
        time.sleep(10)
        try:
            finance_tick()
        except Exception as e:
            print(f"[財經] 背景更新發生錯誤: {e}")

def start_finance_worker():
    threading.Thread(target=finance_worker, daemon=True).start()

def finance_block(user_text="", compact=False):
    """放進她記憶裡的財經部分（只含 10 天內的資料）"""
    if not finance_enabled():
        return ""
    watching = "、".join(w["name"] for w in effective_watchlist()) or "（還沒設定）"
    lines = [f"■ 財經快訊（金十數據）：岡部正在關注：{watching}。"]
    if compact:
        return "\n".join(lines)
    now = now_dt()
    cutoff = now - timedelta(days=FINANCE_TTL_DAYS)
    news = [n for n in finance["news"] if (parse_iso(n["ts"]) or now) >= cutoff]
    q = bigrams(to_simplified(user_text))
    def score(n):
        ts = parse_iso(n["ts"]) or now
        age_h = (now - ts).total_seconds() / 3600
        return (10 if n.get("important") else 0) + (4 if "macro" in n["tags"] else 0) + 3 * len(q & bigrams(n["text"])) - age_h / 12
    top = sorted(news, key=score, reverse=True)[:8]
    top.sort(key=lambda n: n["ts"])
    if top:
        lines.append(f"以下是你最近看到的快訊摘要（只保留最近 {FINANCE_TTL_DAYS} 天，到期會自動忘記；是新聞摘要，不是你的看法，也不是投資建議；被問到太久以前的就說已經不記得了）：")
        for n in top:
            ts = parse_iso(n["ts"]) or now
            lines.append(f"- {ts.month}/{ts.day} {ts:%H:%M}{'（重要）' if n.get('important') else ''}：{n['text'][:100]}")
    recent = [a for a in finance["alerts"] if (parse_iso(a["ts"]) or now) >= cutoff][-3:]
    if recent:
        lines.append("你最近主動提醒過岡部：")
        lines += [f"- {(parse_iso(a['ts']) or now):%m/%d %H:%M}：{a['zh'][:60]}" for a in recent]
    return "\n".join(lines)

load_finance()
try:
    purge_expired()
except Exception as e:
    print(f"[財經] 啟動時清理失敗: {e}")

# ---------- 網頁用的財經 API ----------
def finance_snapshot():
    with mem_lock:
        purge_expired()
        st = dict(finance["state"])
        return {"version": finance["version"], "ttl_days": FINANCE_TTL_DAYS, "dir": MEM_DIR, "settings": dict(finance["settings"]), "state": st,
                "watchlist": list(finance["watchlist"]), "auto_watch": [w for w in effective_watchlist() if w.get("auto")], "presets": {k: v for k, v in FINANCE_PRESETS.items()},
                "news": sorted(finance["news"], key=lambda n: n["ts"], reverse=True)[:150],
                "alerts": sorted(finance["alerts"], key=lambda a: a["ts"], reverse=True)[:30]}

@bp.route("/api/finance", methods=["GET"])
def api_finance_get():
    return jsonify(finance_snapshot())

@bp.route("/api/finance/settings", methods=["POST"])
def api_finance_settings():
    d = request.get_json(silent=True) or {}
    with mem_lock:
        s = finance["settings"]
        for k in ("enabled", "voice", "mute", "cards"):
            if k in d:
                s[k] = bool(d[k])
        if d.get("sensitivity") in ("low", "normal", "high"):
            s["sensitivity"] = d["sensitivity"]
        if "enabled" in d and s["enabled"]:
            fin_rt["next_fetch"] = 0.0
        save_finance()
    return jsonify(dict(finance["settings"]))

def _clean_keywords(raw):
    parts = re.split(r"[,，、;；\n]+", raw) if isinstance(raw, str) else (raw if isinstance(raw, list) else [])
    out = []
    for p in parts:
        p = clean_text(p, 30)
        if p and p not in out:
            out.append(p)
    return out[:20]

@bp.route("/api/finance/watch", methods=["POST"])
def api_finance_watch_add():
    d = request.get_json(silent=True) or {}
    name = clean_text(d.get("name"), 20)
    if not name:
        return jsonify({"error": "請輸入名稱"}), 400
    extra = _clean_keywords(d.get("keywords"))
    with mem_lock:
        if any(norm(w["name"]) == norm(name) for w in finance["watchlist"]):
            return jsonify({"error": "已經在清單裡了"}), 400
        if len(finance["watchlist"]) >= 30:
            return jsonify({"error": "最多 30 項"}), 400
        kws = extra or FINANCE_PRESETS.get(name) or [name]
        if name not in kws:
            kws = [name] + kws
        item = {"id": new_id("w"), "name": name, "keywords": kws, "created": iso()}
        finance["watchlist"].append(item)
        save_finance()
    return jsonify(item)

@bp.route("/api/finance/watch/<wid>", methods=["PUT", "DELETE"])
def api_finance_watch_item(wid):
    with mem_lock:
        w = next((x for x in finance["watchlist"] if x["id"] == wid), None)
        if not w:
            return jsonify({"error": "找不到這一項"}), 404
        if request.method == "DELETE":
            finance["watchlist"].remove(w)
        else:
            kws = _clean_keywords((request.get_json(silent=True) or {}).get("keywords"))
            if not kws:
                return jsonify({"error": "至少要有一個關鍵字"}), 400
            w["keywords"] = kws
        save_finance()
    return jsonify({"ok": True})

@bp.route("/api/finance/refresh", methods=["POST"])
def api_finance_refresh():
    if not finance_enabled():
        return jsonify({"error": "請先啟用財經快訊"}), 400
    added, cands, err = finance_fetch_and_store()
    if err:
        return jsonify({"error": err}), 502
    return jsonify({"added": added, "candidates": cands, "fetched": finance["state"].get("last_count")})

@bp.route("/api/finance/clear", methods=["POST"])
def api_finance_clear():
    with mem_lock:
        finance["news"], finance["alerts"] = [], []
        fin_rt["pending"] = []
        save_finance()
        dropped = 0
        if os.path.exists(TRANSCRIPT_FILE):
            kept = []
            with open(TRANSCRIPT_FILE, encoding="utf-8", errors="replace") as f:
                for line in f:
                    try:
                        if json.loads(line).get("fin"):
                            dropped += 1
                            continue
                    except Exception:
                        pass
                    kept.append(line)
            tmp = TRANSCRIPT_FILE + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                f.writelines(kept)
            os.replace(tmp, TRANSCRIPT_FILE)
        history.clear()
        if memory["meta"]["enabled"]:
            restore_history(transcript_read())
    return jsonify({"ok": True, "transcript_removed": dropped})

@bp.route("/api/finance/poll")
def api_finance_poll():
    """網頁每 10 秒問一次：有沒有她想說的新提醒，以及要顯示在聊天欄的快訊卡片"""
    fin_rt["last_client_poll"] = time.time()
    after = request.args.get("after", type=int, default=-1)
    nafter = request.args.get("news_after", type=int, default=-1)
    with mem_lock:
        last = max([a.get("seq", 0) for a in finance["alerts"]] + [0])
        cards_on = bool(finance["settings"].get("cards", True))
        out = {"last": last, "news_last": int(finance["state"].get("news_seq", 0)), "voice": bool(finance["settings"].get("voice")),
               "cards_on": cards_on, "alerts": [], "cards": []}
        if not finance_enabled():
            return jsonify(out)
        if cards_on:
            now = now_dt()
            if nafter < 0:      # 剛連線：先給最近 1 小時內的重點快訊
                pool = [n for n in sorted(finance["news"], key=lambda n: n.get("seq", 0)) if n.get("card") and (now - (parse_iso(n["ts"]) or now)).total_seconds() < 3600][-5:]
            else:
                pool = [n for n in sorted(finance["news"], key=lambda n: n.get("seq", 0)) if n.get("card") and n.get("seq", 0) > nafter][:8]
            out["cards"] = [{"seq": n.get("seq", 0), "ts": n["ts"], "text": n["text"], "important": bool(n.get("important")), "tags": n.get("tags", []),
                             "watch": n.get("watch", []), "link": n.get("link", "")} for n in pool]
        if after < 0:
            return jsonify(out)
        for a in sorted(finance["alerts"], key=lambda x: x["seq"]):
            if a["seq"] > after:
                reply_html, queue = parse_reply(a["raw"])
                age = (now_dt() - (parse_iso(a["ts"]) or now_dt())).total_seconds()
                out["alerts"].append({"seq": a["seq"], "ts": a["ts"], "headline": a["headline"], "reply": reply_html, "queue": queue, "stale": age > STALE_ALERT_SECS})
    return jsonify(out)
