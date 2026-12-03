# 開發說明

## 執行測試

```bash
pip install pytest
pytest                              # Python：安全、設定、群益登入、專案檢查
node tests/js/test_vad.js           # 持續聆聽的起訖判斷
node tests/js/test_vad_browser.js   # 瀏覽器辨識引擎
```

測試會把程式複製到暫存資料夾再執行，不會讀到或改動你自己的 `.env`、`memory/`。
GitHub Actions（`.github/workflows/tests.yml`）會在每次 push 時自動執行同樣的測試。

給想修改或延伸這個專案的人：檔案結構、各功能的設定與注意事項。安裝與功能介紹請看 [README](../README.md)。

## 安全：從手機或 ngrok 連線

- 在主機上用 `http://127.0.0.1:5000` 開：不用密碼。
- 其他連線（ngrok 網址、手機、同一個 Wi-Fi 的電腦）都要先登入。
  - 不用設定也能用：**第一次啟動會自動產生一組密碼**，印在終端機的 `[安全]` 訊息裡，並存在 `memory/.remote_password`（不會上傳）。
  - 想用自己的密碼：在 `.env` 寫 `AMADEUS_PASSWORD=...`。換密碼後，之前登入過的裝置都要重新登入。
  - 登入一次可以維持 30 天，`/logout` 登出。同一來源密碼錯 5 次會暫停 10 分鐘。
- 伺服器預設只聽本機（`AMADEUS_HOST=127.0.0.1`），ngrok 照樣能用；要讓同一個 Wi-Fi 的手機直接連才改成 `0.0.0.0`。
- Flask 除錯頁預設關閉（它能在你的電腦上執行程式碼），只有 `AMADEUS_DEBUG=1` 而且是本機模式時才會打開。
- 修改資料的請求如果來自其他網站（瀏覽器的 Origin 不同）會被拒絕，避免你瀏覽別的網頁時被偷偷呼叫。
- 報價程式 `stock_feed.py` 送報價不用登入；網站對外開放時請設定 `AMADEUS_STOCK_TOKEN`，並讓 `stock_feed.py` 帶同一組。

## 群益報價（選用，只有 Windows）

看盤功能可以用模擬報價（不用帳號）或群益 SKCOM 的真實報價。

1. 到群益證券官網下載 API 元件（SKCOM，本專案以 2.13.59 版開發），解壓縮後把 `CapitalAPI_2.13.59_PythonExample`
   整個資料夾放在專案根目錄（或用 `CAPITAL_SKCOM_DLL` 指定 `SKCOM.dll` 的位置）。**SDK 不在這個 repo 裡**，請自行向群益取得並遵守其使用條款。
2. `pip install comtypes pywin32`（`requirements.txt` 在 Windows 上會自動安裝），並使用 64 位元的 Python。
3. 三種用法：
   - 網站內建連線：在 `.env` 填 `CAPITAL_ID`、`CAPITAL_PASSWORD`，網站啟動時會自動登入（`modules/skcom.py`）。
   - 獨立的報價程式：`python stock_feed.py --source skcom`（帳號密碼只留在本機）；先用 `--source sim` 模擬報價確認網頁正常。
   - 下載歷史 K 線：`python stock.py`（存成 CSV，位置可用 `STOCK_OUTPUT_DIR` 設定）。
4. 只有讀取報價，**沒有任何下單功能**。

## 檔案結構：要改什麼，就開哪個檔案



```
web_amadeus.py            主程式：只負責建立 Flask、掛上各模組、啟動背景工作
start_all.bat             Windows 一鍵啟動（語音伺服器＋網站，可加 ngrok）
stock_feed.py             獨立的報價程式（模擬／群益），把報價送進網站
stock.py                  群益歷史 K 線下載
voice_server/             語音伺服器 sbv2_server.py（放進 Style-Bert-VITS2 使用）
modules/
  config.py               路徑、金鑰（讀 .env）、Gemini client
  prompt.py               人格設定 system_prompt（想改她的說話方式 → 這裡）
  reply.py                表情代號、Gemini 回覆解析
  video.py                一起看 YouTube：字幕、時間軸
  memory.py               記憶系統與 /api/memory/*
  finance.py              財經快訊（金十）與 /api/finance/*
  chat.py                 /api/chat、/api/watch/*
  stock_watch.py          一起看盤與 /api/stock/*
  skcom.py                群益 SKCOM 報價（Windows）
  tts.py                  語音參數與 /api/tts（想調聲音 → 這裡）
  stt.py                  語音辨識 /api/stt（持續聆聽選用 gemini 引擎時，錄音送來這裡轉文字）
  music.py                背景音樂 /api/music
  security.py             安全：遠端登入密碼、只聽本機、擋跨站請求（設定在 .env）
  utils.py                共用小工具
templates/web_amadeus.html   網頁骨架（HTML）
static/web/css/amadeus.css   樣式
static/web/js/               前端程式，依檔名順序載入（01 → 09）
  01-core        Live2D 角色、版面、對話、表情、語音、相機
  02-watch-video 一起看 YouTube
  03-music       背景音樂
  04-memory      記憶面板
  05-finance     財經快訊面板
  06-stock       看盤面板
  07-stock-chart K 線圖
  08-price-alert 到價通知
  09-vad         持續聆聽（Silero VAD）；靈敏度在檔案最上面的 VAD_CFG
```

## 持續聆聽（Silero VAD）

輸入列的「聲波」按鈕。開啟後麥克風一直聽，[Silero VAD](https://github.com/snakers4/silero-vad) 判斷你開始說話與說完，
說完自動辨識並送出，不用再按麥克風。再按一次聲波按鈕（或麥克風按鈕）即可關閉，麥克風也會一起釋放。

- VAD 在瀏覽器裡執行（經由 [@ricky0123/vad-web](https://github.com/ricky0123/vad)，從 CDN 載入，第一次開啟才會下載）。
- 辨識引擎（`VAD_CFG.engine`）：
  - `'browser'`（預設）：用瀏覽器內建的語音辨識（Chrome 的 Web Speech，語言看 `VAD_CFG.lang`，預設 `zh-TW`）。
    不佔 Gemini 額度、邊說邊出字；Silero VAD 只負責判斷「什麼時候說完」，說完就把辨識到的字送出。瀏覽器不支援時自動改用 gemini。
  - `'gemini'`：錄音上傳到 Google 讓 Gemini 辨識（會用掉 Gemini 額度，免費版每天有次數上限，額度用完會 429）。
    可用環境變數 `AMADEUS_STT_MODEL` 指定辨識用的模型。
- 對話用的模型可用環境變數 `AMADEUS_MODEL` 指定（預設 `gemini-3.6-flash`）；額度用完時畫面會顯示說明。
- 速度：辨識時把 Gemini 的思考調到最低（`AMADEUS_STT_THINKING`，預設 `MINIMAL`），文字邊辨識邊顯示在輸入框。
  後端 Console 會印出每句的耗時；網頁的開發人員工具（F12）Console 也會印出「說完到辨識完」的時間。
  還嫌慢的話：把 `VAD_CFG.redemptionMs` 調小，或用 `AMADEUS_STT_MODEL` 換成更快的模型（例如 Flash-Lite）。
- 要用 https 或 localhost（和相機、麥克風一樣的限制）。
- 她說話的時候偵測到的聲音會被當成回音忽略；`VAD_CFG.bargeIn = true` 可改成「你一開口就打斷她」，建議戴耳機再開。
- 靈敏度、「說完」要靜音多久，都在 `static/web/js/09-vad.js` 最上面的 `VAD_CFG`。
- 「開始／說完」是 `09-vad.js` 自己用 Silero 每 32 毫秒給的人聲機率判斷（`VadSegmenter`），背景有聲音時也不會卡住不結束。
- 除錯：`VAD_CFG.debug = true` 時，持續聆聽開著的期間，輸入框會即時顯示「人聲機率／最近最高／門檻」，
  聲音太小被當成雜音時也會寫出原因；F12 Console 會印出每一段的時間明細（VAD 判定 → 開始上傳 → 辨識完成）。
  確認沒問題後可改成 `false`。
- 說話常沒被聽到：先看輸入框的「最近最高」，如果你說話時只有 0.3 左右，就把 `positiveSpeechThreshold` 調低（0.25），或把麥克風音量調大。

## 新增一個功能

1. 在 `modules/` 新增 `my_feature.py`，裡面寫 `bp = Blueprint("my_feature", __name__)`，路由用 `@bp.route(...)`。
2. 在 `web_amadeus.py` 的 `import` 與註冊清單各加一行。
3. 前端要新增畫面，就在 `static/web/js/` 加一個檔案，並在 `templates/web_amadeus.html` 底部加一行 `<script src=...>`。

## 寫程式時的注意事項

- **模組之間只往「下層」匯入**（例如 `finance` 可以匯入 `memory`，反過來不行），避免循環匯入。
  少數必須「往上」呼叫的地方（`memory` → `finance`、`stock_watch` → `skcom`），是把 `import` 寫在函式裡面，檔案裡有註解標示。
- `memory`、`finance` 是整個程式共用的 dict。要重新載入內容時請用 `.clear()` + `.update()`，
  **不要寫成 `memory = {...}`**（其他模組手上拿的還是舊的物件，會讀到過期資料）。
- 前端的 JS 檔共用同一個全域範圍（和原本同一個 `<script>` 一樣），所以 `01-core.js` 裡的函式可以直接在其他檔案使用。
  載入時就會執行的程式碼，只能用到「排在它前面」的檔案裡的 `const` / `let`。
- 修改 CSS／JS 後，瀏覽器沒更新請按 Ctrl+F5。

## 不要上傳到 GitHub 的東西

已寫進 `.gitignore`，`git add` 時會自動略過：

- `.env`（金鑰、密碼）、`memory/`（對話記憶、個人資料、登入密碼與金鑰）
- Live2D 模型、背景音樂（`static/kurisu/`、`static/music/` 只上傳說明檔）、語音模型（`model_assets/`）
- 群益 SDK（`CapitalAPI_*/`）

注意：`.gitignore` 的規則**不能在同一行後面寫註解**，要寫註解請另起一行。
