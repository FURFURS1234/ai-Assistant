# 語音伺服器（Style-Bert-VITS2）

Amadeus 的聲音由 [Style-Bert-VITS2](https://github.com/litagin02/Style-Bert-VITS2)（SBV2）產生。
它是**另一個程式、另一個 Python 環境**，網站透過 `http://127.0.0.1:9881/tts` 呼叫它。

## 為什麼不和網站共用同一個 Python 環境

- SBV2 需要 Python 3.10、PyTorch（CUDA）、固定版本的 numpy／transformers，安裝檔約數 GB；網站只需要幾個小套件。
- 放在一起的話，之後 `pip install -U google-genai` 之類的更新可能改動 SBV2 依賴的套件，聲音就壞了。
- 兩邊本來就是用 HTTP 溝通，分開也不會變慢；不需要語音的人可以完全不裝 SBV2。
- 一鍵啟動兩個：專案根目錄的 `start_all.bat`（在 `.env` 設定 `SBV2_DIR`）。

## 安裝

1. 依照 [Style-Bert-VITS2 的說明](https://github.com/litagin02/Style-Bert-VITS2) 安裝（Windows 可用它的安裝批次檔，會自帶 Python 3.10 與 venv）。
2. 把這個資料夾的 `sbv2_server.py`、`start_sbv2.bat` 複製到 Style-Bert-VITS2 資料夾的最上層（和 `initialize.py` 同一層）。
3. 把語音模型放在 `Style-Bert-VITS2\model_assets\<模型名稱>\`（需要 `config.json`、`*.safetensors`、`style_vectors.npy`）。
   預設使用名為 `kurisu` 的模型，可用環境變數 `SBV2_MODEL` 換成別的名稱；找不到時會用資料夾裡的第一個模型。
   **本專案不附語音模型**，請使用你自己有權使用的模型（例如 SBV2 `initialize.py` 下載的預設模型，或用自己錄製的聲音訓練）。
4. 在 Amadeus 的 `.env` 寫上 `SBV2_DIR=C:\你的路徑\Style-Bert-VITS2`，之後用 `start_all.bat` 就會一起啟動。
   也可以手動執行 Style-Bert-VITS2 資料夾裡的 `start_sbv2.bat`。

啟動後打開 http://127.0.0.1:9881/ 是測試頁面，可以直接試聽、調整參數。
網站那邊可以用 `python web_amadeus.py --test-tts` 確認連得上。

## 安全

`sbv2_server.py` 只聽本機（`127.0.0.1:9881`），其他電腦連不到；外部的人只能透過網站（要登入）間接使用。

## 授權

這個資料夾的檔案採用 **GNU Affero General Public License v3.0**（全文見 [LICENSE](LICENSE)），
因為 `sbv2_server.py` 會匯入 [Style-Bert-VITS2](https://github.com/litagin02/Style-Bert-VITS2)（AGPL-3.0／LGPL-3.0）的程式庫。
修改後若架設成服務讓別人使用，需依 AGPL 提供修改後的原始碼。專案其他部分採用 MIT，見根目錄的 [LICENSE](../LICENSE)。
