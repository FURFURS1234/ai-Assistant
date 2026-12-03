# Amadeus

> 以《Steins;Gate 0》的 AI「Amadeus」為靈感，住在瀏覽器裡、會聽、會說、會記得你的 AI 助手。

![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)
![Flask](https://img.shields.io/badge/Flask-3.x-000000?logo=flask&logoColor=white)
![Gemini](https://img.shields.io/badge/Google-Gemini-4285F4?logo=google&logoColor=white)
![Live2D](https://img.shields.io/badge/Live2D-Cubism%202-FF6F61)
![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Web-lightgrey)
![License](https://img.shields.io/badge/License-MIT-green)
[![tests](https://github.com/FURFURS1234/ai-Assistant/actions/workflows/tests.yml/badge.svg)](https://github.com/FURFURS1234/ai-Assistant/actions/workflows/tests.yml)

結合大型語言模型、Live2D 角色、語音合成與語音辨識的個人助手。
除了聊天，她還會記住你說過的事、陪你一起看 YouTube、盯盤報價、推送財經快訊。

## 目錄

- [展示](#展示)
- [功能](#功能)
- [系統架構](#系統架構)
- [技術重點](#技術重點)
- [快速開始](#快速開始)
- [重現完整效果：角色、語音、群益報價](#重現完整效果角色語音群益報價)
- [專案結構](#專案結構)
- [授權](#授權)
- [第三方元件](#第三方元件)
- [聲明](#聲明)

## 展示

> 角色模型與語音有版權，不包含在 repo 中，展示影片在作者自己的電腦上錄製。

<!-- 把展示影片或截圖放在這裡，例如：
[![展示影片](docs/images/screenshot.png)](https://youtu.be/你的影片)
-->

## 功能

| 功能 | 說明 |
|---|---|
| 💬 角色對話 | Gemini 驅動，有固定人格設定；回覆會帶表情代號，Live2D 角色跟著切換表情與嘴型 |
| 🎙️ 持續聆聽 | 開啟後不用按按鈕，說完話自動辨識並送出；她說話時的回音會被忽略 |
| 🔊 語音回覆 | Style-Bert-VITS2 合成日文語音，邊播放邊對嘴 |
| 🧠 長期記憶 | 自動整理「關於你的事實」「每次對話的摘要」「之後要追問的事」，可匯出、匯入、清除 |
| 📷 看得見 | 開啟鏡頭後，傳出的訊息會附上畫面，她可以針對看到的東西回應 |
| 📺 一起看 YouTube | 讀取字幕時間軸，在影片播放途中即時發表感想 |
| 📈 一起看盤 | 自選股、K 線圖、到價通知；支援群益 SKCOM 即時報價或模擬報價 |
| 📰 財經快訊 | 背景抓取金十快訊，依關鍵字過濾，重要消息主動提醒 |
| 🎵 背景音樂 | 自動列出資料夾裡的音樂 |
| 📱 手機使用 | 透過 ngrok 從手機連線，有登入密碼保護 |

## 系統架構

```mermaid
flowchart LR
    subgraph Browser["瀏覽器（手機／電腦）"]
        UI["網頁介面<br/>Live2D・聊天・看盤"]
        VAD["Silero VAD<br/>＋ Web Speech 辨識"]
    end
    subgraph Server["Flask 伺服器（web_amadeus.py）"]
        SEC["security<br/>登入・跨站防護"]
        MOD["modules/<br/>chat・memory・finance<br/>stock_watch・video・tts"]
    end
    VAD -->|辨識文字| UI
    UI <-->|HTTP / JSON| SEC --> MOD
    MOD <-->|google-genai| GEM["Google Gemini"]
    MOD <-->|HTTP :9881| TTS["語音伺服器<br/>Style-Bert-VITS2"]
    MOD <-->|COM| SK["群益 SKCOM<br/>即時報價"]
    MOD -->|JSON 檔| MEM[("memory/<br/>記憶・對話紀錄")]
    FEED["stock_feed.py<br/>獨立報價程式"] -->|token 驗證| MOD
```

- **前後端分離成模組**：後端每個功能是一個 Flask Blueprint（`modules/`），前端每個功能一個 JS 檔，修改時只需要動對應的檔案。
- **語音伺服器獨立**：Style-Bert-VITS2 需要 PyTorch 與固定版本的套件，所以用獨立的 Python 環境執行，兩邊透過 HTTP 溝通，不需要語音的人可以完全不裝。

## 技術重點

### 低延遲的語音輸入

最初的做法是錄音後上傳給 Gemini 辨識，實測「說完到看到文字」要 12 秒以上，而且會消耗 API 額度。後來改成：

- **Silero VAD**（在瀏覽器裡以 ONNX 執行）每 32 毫秒判斷一次「是不是人聲」，自己實作起訖判斷（`VadSegmenter`），
  解決套件內建邏輯在背景噪音下「一直不結束」的問題。
- **辨識交給瀏覽器內建的 Web Speech API**，邊說邊顯示文字；VAD 判定說完後 1 秒內送出，不佔 Gemini 額度。
- 辨識與送出分成兩條佇列，連續說兩句話時第二句不用等第一句的回覆。
- 她說話期間與之後短暫時間內的聲音視為回音並忽略，避免自己跟自己對話。

### 安全設計

網站可透過 ngrok 從外部連線，因此預設就要安全：

- 只聽本機（`127.0.0.1`）；本機免密碼，其他來源一律要登入。第一次啟動自動產生隨機密碼，不需要設定就有保護。
- 經由 ngrok 等代理進來的請求，即使來源是 `127.0.0.1` 也視為外部（檢查代理標頭與 Host，防 DNS rebinding）。
- 擋跨站請求（檢查 Origin）、登入失敗次數限制、密碼變更後舊登入自動失效、Flask 除錯頁在對外模式強制關閉。
- 金鑰與個人資料只放在 `.env`、`memory/`，並由 `.gitignore` 排除。
- 以自動化測試逐一檢查所有路由在未登入時都會被擋下。

### 自動化測試

每次 push 都會由 GitHub Actions 在 Python 3.10／3.12 與 Node.js 上執行（[`tests/`](tests/)）：

- **安全**：所有路由未登入時一律被擋、登入／登出、跨站請求、DNS rebinding、暴力破解鎖定、上傳大小限制
- **語音輸入**：VAD 起訖判斷、回音忽略、瀏覽器辨識引擎（在 Node 中模擬瀏覽器）
- **群益登入**：以模擬元件重現「重新登入回傳 1129」的問題並驗證修正
- **專案檢查**：語法、`requirements.txt` 編碼、`.bat` 換行格式、`.gitignore` 規則

本機執行：`pip install pytest` 後執行 `pytest`，以及 `node tests/js/test_vad.js`。

### 其他

- **長期記憶**：對話累積到一定量時，背景執行緒用 Gemini 摘要並抽取事實，以相似度去重；寫檔採「先寫暫存檔再取代」，避免中斷時損毀。
- **群益 SKCOM 整合**：COM 元件需要自己的訊息迴圈，放在專屬執行緒處理；處理群益「同一程式只能登入一次」「失敗後 5 秒內不能重試」等限制。
- **API 額度用完**（429）時顯示看得懂的說明，並可用環境變數切換模型。

## 快速開始

需要 Python 3.10 以上，以及一組 [Gemini API 金鑰](https://aistudio.google.com/apikey)。

```bash
git clone https://github.com/FURFURS1234/ai-Assistant.git
cd ai-Assistant
pip install -r requirements.txt
copy .env.example .env        # macOS／Linux 用 cp；然後在 .env 填入 GEMINI_API_KEY
python web_amadeus.py         # 開啟 http://127.0.0.1:5000
```

Windows 可以直接執行 `start_all.bat`（語音伺服器＋網站一起啟動），`start_all.bat ngrok` 會再開 ngrok 通道給手機使用，
登入密碼會顯示在網站視窗的 `[安全]` 訊息裡。

### 選用的部分（沒有也能聊天）

| 功能 | 需要什麼 | 說明 |
|---|---|---|
| 語音回覆 | Style-Bert-VITS2 ＋ 語音模型 | [voice_server/README.md](voice_server/README.md) |
| Live2D 角色 | Live2D Cubism 2 模型 | [static/kurisu/README.md](static/kurisu/README.md) |
| 背景音樂 | 音樂檔 | 放進 `static/music/` |
| 群益即時報價 | Windows、群益帳號與 API 元件 | 見下一節 |

所有設定項目都列在 [`.env.example`](.env.example)。

## 重現完整效果：角色、語音、群益報價

本 repo 不附這些素材，以下是作者使用的來源。
**角色模型與語音資料的授權狀態並不明確，下載與使用前請自行判斷，僅建議個人學習使用，請勿再散布。**

### 1. Live2D 角色模型

| | |
|---|---|
| 來源 | [FrancescoCaracciolo/Amadeus](https://github.com/FrancescoCaracciolo/Amadeus)（README 中有模型下載連結；該專案作者表示不清楚模型的原作者） |
| 格式 | Live2D Cubism 2（壓縮檔 `kurisu.tar.gz`） |

```bash
# 在專案根目錄執行（Windows 10 以上內建 tar）
tar -xf kurisu.tar.gz -C static
```

解壓縮後應該會有 `static/kurisu/kurisu.model.json`，重新整理網頁就會看到角色。

### 2. 語音

需要先安裝 [Style-Bert-VITS2](https://github.com/litagin02/Style-Bert-VITS2)，並依 [voice_server/README.md](voice_server/README.md) 設定。語音模型有兩種選擇：

- **不訓練，直接使用**：Style-Bert-VITS2 安裝時會下載預設模型（例如 `jvnv-F1-jp`），
  在 `.env` 設定 `SBV2_MODEL=jvnv-F1-jp` 即可；聲音不是紅莉棲，但這些模型的使用條款較明確。
- **自己訓練角色語音**：作者使用的訓練資料是 Hugging Face 上的
  [zhonglongbao/makise-kurisu-vn-voicelines](https://huggingface.co/datasets/zhonglongbao/makise-kurisu-vn-voicelines)（擷取自遊戲的台詞語音），
  訓練方式請參考 Style-Bert-VITS2 的官方說明。訓練出的模型資料夾放進 `Style-Bert-VITS2/model_assets/` 後，
  把 `SBV2_MODEL` 設成資料夾名稱。這份資料的語音權利屬於遊戲公司與配音員，訓練出的模型請勿公開散布。

### 3. 群益即時報價（Windows）

1. 開立群益證券帳戶，並在官網簽署 API 使用同意書（簽署後通常隔天生效）。
2. 到 [群益 API 下載專區](https://www.capital.com.tw/web/#/download/ApiTrading/ApiTradinginfo) 下載 Python 範例＋API 元件
   （本專案以 `CapitalAPI_2.13.59_PythonExample` 開發），把解壓縮後的資料夾整個放在專案根目錄。
3. 安裝 [Visual C++ 可轉散發套件（x64）](https://aka.ms/vs/17/release/vc_redist.x64.exe)。
4. 在 `CapitalAPI_2.13.59_PythonExample/元件/x64/install.bat` 按右鍵 →「以系統管理員身分執行」，註冊 `SKCOM.dll`。
5. 安裝群益的**電子交易憑證**：新版 API 採雙因子登入，**只看報價也需要有效憑證**；較新的版本還需要先用官方「驗證小工具」完成驗證，請依官網的 API 申請說明操作。
6. 可以先執行資料夾裡的 `SKCOMTester.exe` 確認能登入，再到網頁的看盤面板登入，或在 `.env` 填 `CAPITAL_ID`、`CAPITAL_PASSWORD` 讓網站啟動時自動登入。

沒有群益帳戶也能用：`python stock_feed.py --source sim` 會送出模擬報價。

## 專案結構

```
web_amadeus.py        主程式：建立 Flask、掛上各模組、啟動背景工作
modules/              後端功能模組（每個檔案一個 Blueprint）
  chat.py               對話、一起看影片
  memory.py             長期記憶
  finance.py            財經快訊
  stock_watch.py        看盤、K 線、到價通知
  skcom.py              群益 SKCOM 即時報價
  security.py           登入與安全機制
  tts.py / stt.py       語音合成／語音辨識
tests/                自動化測試（pytest ＋ Node.js）
templates/            網頁骨架
static/web/           前端程式（js/ 依 01～09 順序載入）與樣式
voice_server/         語音伺服器（搭配 Style-Bert-VITS2）
stock_feed.py         獨立的報價程式（模擬／群益）
docs/DEVELOPMENT.md   開發說明：完整檔案結構、各功能設定、注意事項
```

## 授權

- 本專案的程式碼採用 [MIT License](LICENSE)：可以自由使用、修改、散布（包含商用），只要保留著作權與授權聲明。
- **例外**：[`voice_server/`](voice_server/) 資料夾使用 Style-Bert-VITS2 的程式庫，因此採用 [GNU AGPL-3.0](voice_server/LICENSE)。
  網站本體透過 HTTP 呼叫語音伺服器，兩者是各自獨立的程式。
- MIT 授權只涵蓋本 repo 的程式碼，不涵蓋角色名稱、設定或任何第三方素材（見下方[聲明](#聲明)）。

## 第三方元件

| 元件 | 用途 | 授權 |
|---|---|---|
| [Silero VAD](https://github.com/snakers4/silero-vad) | 人聲偵測 | MIT |
| [@ricky0123/vad-web](https://github.com/ricky0123/vad) | Silero VAD 的瀏覽器版本 | 見原專案 |
| [Style-Bert-VITS2](https://github.com/litagin02/Style-Bert-VITS2) | 語音合成 | AGPL-3.0 / LGPL-3.0 |
| [pixi-live2d-display](https://github.com/guansss/pixi-live2d-display)、[PixiJS](https://github.com/pixijs/pixijs) | Live2D 顯示 | 見原專案 |
| [Flask](https://github.com/pallets/flask)、[google-genai](https://github.com/googleapis/python-genai) | 後端、Gemini API | 見原專案 |
| 群益 SKCOM | 即時報價 | 群益證券使用條款（不包含在本 repo） |

不包含在本 repo 的素材：Live2D 角色模型、語音模型與訓練資料、背景音樂、群益 SDK。請使用你自己有權使用的素材。

## 聲明

**本專案僅供個人學習使用。**

- 這是個人練習與作品展示用的非官方粉絲專案，與《Steins;Gate》系列的權利方（MAGES. 等）沒有任何關係，也未獲其授權或認可。
- 角色名稱與設定的權利屬於其原權利方；本 repo 不包含任何角色模型、圖片、語音或遊戲素材。
- 請勿將本專案用於商業用途，或用於冒充他人、製作深偽內容等可能侵害他人權益的用途。
- 看盤與財經功能僅供學習程式設計，不構成任何投資建議；本專案沒有下單功能。
