@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Amadeus 啟動器
rem 一鍵啟動：語音伺服器（Style-Bert-VITS2，有設定才啟動）＋ 網站。
rem 用法：start_all.bat          只在這台電腦用
rem       start_all.bat ngrok    另外開 ngrok 通道（手機、外部連線用；登入密碼在網站視窗的 [安全] 訊息裡）

rem 從 .env 讀 SBV2_DIR（語音伺服器所在的 Style-Bert-VITS2 資料夾）
set "SBV2_DIR_CFG="
if exist ".env" for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do if /i "%%A"=="SBV2_DIR" set "SBV2_DIR_CFG=%%B"
if not defined SBV2_DIR if defined SBV2_DIR_CFG set "SBV2_DIR=%SBV2_DIR_CFG%"

if not defined SBV2_DIR goto no_voice
if not exist "%SBV2_DIR%\start_sbv2.bat" goto bad_voice
echo 啟動語音伺服器：%SBV2_DIR%
start "Amadeus 語音 (SBV2)" cmd /k call "%SBV2_DIR%\start_sbv2.bat"
goto web

:bad_voice
echo 找不到 "%SBV2_DIR%\start_sbv2.bat"，這次不啟動語音。
echo 請把 voice_server 資料夾裡的 sbv2_server.py 和 start_sbv2.bat 複製到 Style-Bert-VITS2 資料夾。
goto web

:no_voice
echo 沒有設定 SBV2_DIR，只啟動網站，不會有語音。設定方式見 voice_server\README.md

:web
echo 啟動網站：http://127.0.0.1:5000
start "Amadeus 網站" cmd /k python web_amadeus.py
if /i not "%~1"=="ngrok" goto end
where ngrok >nul 2>nul
if errorlevel 1 (
  echo 找不到 ngrok，請先安裝 https://ngrok.com/download 並放在這個資料夾或 PATH 裡。
  goto end
)
timeout /t 3 >nul
start "ngrok" cmd /k ngrok http 5000

:end
timeout /t 5 >nul
