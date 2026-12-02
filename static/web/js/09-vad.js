// Amadeus 前端 - 持續聆聽（Silero VAD）
// 麥克風一直開著，Silero VAD 每 32 毫秒給一個「這一格是人聲的機率」；
// 我們用這個機率判斷「岡部什麼時候開始說、什麼時候說完」，說完後把這一段錄音送到 /api/stt 轉成文字，再自動送出。
// VAD 套件（@ricky0123/vad-web = Silero VAD 的瀏覽器版）從 CDN 載入，第一次按下按鈕才會下載。
// 「說了什麼」有兩種辨識引擎（VAD_CFG.engine）：
//   'browser'＝瀏覽器內建的語音辨識（Chrome 的 Web Speech），不佔 Gemini 額度、邊說邊出字，預設用這個
//   'gemini' ＝把錄音傳到 /api/stt 讓 Gemini 辨識（會用掉 Gemini 額度，免費版容易 429，而且比較慢）
// 「起訖」的判斷是這個檔案自己做的（VadSegmenter），不用套件內建的，所以背景有聲音時也不會卡住不結束。
// 這個檔案共用全域範圍，載入順序見 templates/web_amadeus.html

// ---------- 設定（想調靈敏度就改這裡）----------
const VAD_CFG = {
    ortVersion: '1.22.0',            // onnxruntime-web 版本
    vadVersion: '0.0.29',            // @ricky0123/vad-web 版本
    model: 'v5',                     // Silero VAD 模型
    positiveSpeechThreshold: 0.35,   // 人聲機率 ≥ 這個值＝在說話；低於＝安靜。常被當成雜音就調低（0.25），背景太吵一直不結束就調高（0.5）
    redemptionMs: 700,               // 連續安靜多久才算「說完」。想更快就調小（500），話中間停頓常被截斷就調大（1000～1400）
    preSpeechPadMs: 500,             // 說話前多保留的錄音，避免第一個字被吃掉
    minSpeechMs: 250,                // 有人聲的總長度短於這個值（咳嗽、碰桌子）直接當雜音
    tailKeepMs: 250,                 // 送出的錄音，在最後一個人聲後只保留這麼長的靜音
    maxUtteranceMs: 30000,           // 一句話最長 30 秒，超過就強制切斷送出（防止卡住）
    bargeIn: false,                  // true＝她說話時你開口就能打斷她。喇叭聲音大、沒戴耳機時容易誤觸，所以預設關閉
    echoTailMs: 700,                 // 她說完後的這段時間仍可能有回音，這段時間內開始的聲音會被忽略
    maxWaitIdleMs: 20000,            // 她還在處理上一句時，最多等這麼久再送出
    engine: 'browser',               // 'browser'＝瀏覽器內建辨識（快、不用額度）；'gemini'＝錄音傳給 Gemini（需要額度）。瀏覽器不支援時自動改用 gemini
    lang: 'zh-TW',                   // 瀏覽器辨識的語言：zh-TW 繁中、zh-CN 簡中、ja-JP 日文、en-US 英文
    settleMaxMs: 1200,               // 說完後，最多再等多久讓瀏覽器把最後幾個字辨識完
    settleQuietMs: 250,              // 辨識文字這麼久沒再變，就當作辨識完了
    debug: true,                     // true＝聽取時在輸入框顯示即時的人聲機率，Console 印出時間明細（確認沒問題後可改成 false）
};

// ---------- 起訖判斷（不依賴瀏覽器，可單獨測試）----------
class VadSegmenter {
    constructor(cfg, cb) { this.cfg = cfg; this.cb = cb; this.reset(); }
    reset() { this.speaking = false; this.pre = []; this.buf = []; this.voiceMs = 0; this.silentMs = 0; this.lastVoice = 0; this.real = false; this.ms = 0; this.peak = 0; }
    // p＝這一格的人聲機率，frame＝這一格的聲音（Float32Array，16kHz）
    feed(p, frame) {
        const c = this.cfg, fms = frame.length / 16;       // 每格幾毫秒
        const voice = p >= c.positiveSpeechThreshold;
        frame = frame.slice();                              // 複製一份，避免套件重複使用同一塊記憶體
        if (!this.speaking) {
            this.pre.push(frame);
            const maxPre = Math.ceil(c.preSpeechPadMs / fms);
            while (this.pre.length > maxPre) this.pre.shift();
            if (!voice) return;
            this.speaking = true; this.buf = this.pre; this.pre = [];
            this.voiceMs = fms; this.silentMs = 0; this.lastVoice = this.buf.length - 1; this.real = false; this.ms = this.buf.length * fms; this.peak = p;
            this.cb.onStart();
            return;
        }
        this.buf.push(frame); this.ms += fms; if (p > this.peak) this.peak = p;
        if (voice) {
            this.voiceMs += fms; this.silentMs = 0; this.lastVoice = this.buf.length - 1;
            if (!this.real && this.voiceMs >= c.minSpeechMs) { this.real = true; this.cb.onRealStart(); }
        } else {
            this.silentMs += fms;
        }
        // 連續安靜夠久＝說完；或單句太長＝強制切斷。（機率介於中間也算安靜，所以不會卡住）
        if (this.silentMs >= c.redemptionMs || this.ms >= c.maxUtteranceMs) this.finish(fms);
    }
    finish(fms) {
        const c = this.cfg, real = this.voiceMs >= c.minSpeechMs;
        const keep = Math.min(this.buf.length, this.lastVoice + 1 + Math.ceil(c.tailKeepMs / fms));
        const frames = this.buf.slice(0, keep), info = { speechMs: this.voiceMs, totalMs: this.ms, silentMs: this.silentMs, peak: this.peak };
        this.reset();
        if (!real) { this.cb.onMisfire(info); return; }
        const out = new Float32Array(frames.reduce((n, f) => n + f.length, 0));
        let o = 0; for (const f of frames) { out.set(f, o); o += f.length; }
        this.cb.onEnd(out, info);
    }
}

let vadInst = null, vadOn = false, vadLoading = false, vadSeg = null;
let vadScriptsPromise = null, vadChain = Promise.resolve(), vadSendChain = Promise.resolve();
let vadIgnoreCurrent = false, vadHearing = false, vadPending = 0, vadLastSpeaking = 0, vadTimer = null;
let vadStartedAt = 0, vadFrameMs = 0, vadLastPlaceholder = 0, vadLastLagWarn = 0;
let vadFrames = 0, vadPeakRecent = 0, vadPeakAt = 0, vadNote = '', vadNoteUntil = 0;
let brRec = null, brWanted = false, brResults = [], brConsumed = { idx: 0, chars: 0 }, brLastAt = 0, brRestartTimer = null, brErrShown = 0;

// ---------- 小工具 ----------
function vadSpeaking() { const st = document.getElementById('state'); return !!st && st.dataset.state === 'speaking'; }

function vadLoadScript(src) {
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('無法載入 ' + src));
        document.head.appendChild(s);
    });
}
function vadLoadScripts() {
    if (!vadScriptsPromise) {
        vadScriptsPromise = (async () => {
            await vadLoadScript(`https://cdn.jsdelivr.net/npm/onnxruntime-web@${VAD_CFG.ortVersion}/dist/ort.wasm.min.js`);
            await vadLoadScript(`https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@${VAD_CFG.vadVersion}/dist/bundle.min.js`);
            if (!window.vad || !vad.MicVAD) throw new Error('VAD 套件載入失敗');
        })().catch(e => { vadScriptsPromise = null; throw e; });   // 失敗時下次可以重試
    }
    return vadScriptsPromise;
}

// 16kHz 單聲道 Float32（-1～1）→ 16-bit PCM WAV
function encodeWav16(samples, sampleRate = 16000) {
    const buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
        const x = Math.max(-1, Math.min(1, samples[i]));
        v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
}

// ---------- 畫面與狀態 ----------
function vadRefresh() {
    isRecording = vadHearing || vadPending > 0;   // 其他功能（財經、看盤、一起看）看到 isRecording 就不會插話
    const btn = document.getElementById('vad-btn'), mic = document.getElementById('mic-btn');
    btn.classList.toggle('vad-on', vadOn);
    btn.classList.toggle('vad-hearing', vadHearing);
    btn.classList.toggle('vad-loading', vadLoading);
    mic.classList.toggle('vad-on', vadOn);
    btn.title = vadOn ? '持續聆聽中（點一下關閉）' : '持續聆聽（說完自動送出）';
    document.getElementById('user-input').placeholder = vadHearing ? '聽取中...' : vadPending > 0 ? '辨識中...' : vadOn ? '直接說話就可以了…' : '輸入或說話...';
}
function vadSetHearing(on) {
    vadHearing = on;
    if (on) setState('listening');
    else if (document.getElementById('state').dataset.state === 'listening') setState('idle');
    vadRefresh();
}
function vadStopSpeaking() {   // 和 toggleMic() 開始錄音時做的事一樣：把她正在說的話停掉
    currentAudioSessionId++; player.pause(); player.currentTime = 0; duckVideo(false);
    if (currentModel) currentModel.internalModel.coreModel.setParamFloat("PARAM_MOUTH_OPEN_Y", 0);
}

// ---------- 一句話說完之後：辨識 → 送出 ----------
// /api/stt 用串流回傳（一行一個 JSON）：邊辨識邊把文字顯示在輸入框，最後一行 {done:true, text:最終文字}
async function vadTranscribe(blob, input) {
    const res = await fetch('/api/stt', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: blob });
    if (!res.ok) { let m = 'HTTP ' + res.status; try { m = (await res.json()).error || m; } catch (e) {} throw new Error(m); }
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '', last = null;
    const handle = line => {
        if (!line.trim()) return;
        const m = JSON.parse(line);
        if (m.error) throw new Error(m.error);
        if (m.t !== undefined) input.value = m.t;          // 邊辨識邊顯示
        if (m.done) last = m;
    };
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
    }
    handle(buf);
    if (!last) throw new Error('辨識沒有完成');
    return last;
}

// 辨識（vadChain）和「送給她」（vadSendChain）分成兩條各自排隊：
// 你連續說兩句話時，第二句的錄音可以馬上上傳辨識，不用等她回覆完第一句。
function vadHandleUtterance(audio, endedAt, info) {
    const input = document.getElementById('user-input');
    const t0 = performance.now();
    const done = () => { vadPending--; vadRefresh(); };
    if (VAD_CFG.debug) console.log(`[持續聆聽] 說完 → 開始上傳：${Math.round(t0 - endedAt)} ms（錄音 ${(audio.length / 16000).toFixed(1)} 秒）`);
    setState('thinking');
    return vadTranscribe(encodeWav16(audio), input).then(r => {
        const text = (r.text || '').trim();
        if (VAD_CFG.debug) console.log(`[持續聆聽] 辨識：上傳到全部完成 ${Math.round(performance.now() - t0)} ms（伺服器 ${r.ms} ms、第一個字 ${r.first_ms} ms）｜說完到辨識完共 ${Math.round(performance.now() - endedAt)} ms`);
        if (!text) { input.value = ''; setState('idle'); done(); return; }      // 沒聽清楚／只是雜音：安靜地略過
        vadSendChain = vadSendChain.then(async () => {
            try {
                for (let w = 0; isProcessingAPI && w < VAD_CFG.maxWaitIdleMs; w += 200) await new Promise(r => setTimeout(r, 200));
                input.value = text;
                await sendMessage();      // sendMessage 一開始就同步讀走輸入框內容，之後別句的辨識文字不會混進來
            } finally { done(); }
        }).catch(() => {});
    }).catch(e => {
        input.value = ''; setState('idle'); done();
        appendMessage('語音辨識失敗：' + escapeHtml(e.message || e), 'sys-msg');
    });
}

// ---------- 瀏覽器內建辨識引擎（Web Speech）----------
// 它自己在背景持續辨識，我們不管它什麼時候「斷句」，只在 Silero VAD 判定說完時，
// 把「上次取走之後新辨識出來的字」整段拿走送出。這樣起訖由 VAD 決定（準），文字由瀏覽器提供（快、免額度）。
function vadEngine() {
    const ok = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
    return (VAD_CFG.engine === 'browser' && ok) ? 'browser' : 'gemini';
}
// 目前還沒被取走的文字
function brPending() {
    let out = '';
    for (let i = brConsumed.idx; i < brResults.length; i++) {
        const t = brResults[i].text;
        out += (i === brConsumed.idx) ? t.slice(Math.min(brConsumed.chars, t.length)) : t;
    }
    return out.trim();
}
// 把目前所有文字標記成「已取走」（用在：她自己說話的回音、雜音）
function brSkipAll() {
    const n = brResults.length;
    brConsumed = n ? { idx: n - 1, chars: brResults[n - 1].text.length } : { idx: 0, chars: 0 };
    if (n && brResults[n - 1].final) brConsumed = { idx: n, chars: 0 };
}
function brTake() {
    const text = brPending();
    brSkipAll();
    return text;
}
function brOnResult(ev) {
    const arr = [];
    for (let i = 0; i < ev.results.length; i++) arr.push({ text: ev.results[i][0].transcript, final: ev.results[i].isFinal });
    brResults = arr; brLastAt = performance.now();
    // 她自己說話時（或剛說完的回音期間），麥克風會收到她的聲音，辨識出來的字不要
    if (vadSpeaking() || Date.now() - vadLastSpeaking < VAD_CFG.echoTailMs || vadIgnoreCurrent) { brSkipAll(); return; }
    if (vadHearing) document.getElementById('user-input').value = brPending();    // 邊說邊顯示
}
function brStart() {
    brWanted = true; brErrShown = 0;
    brOpen();
}
function brOpen() {
    if (!brWanted || brRec) return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const r = new SR();
    r.lang = VAD_CFG.lang; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
    r.onresult = brOnResult;
    r.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
            brWanted = false; stopVad();
            appendMessage('瀏覽器的語音辨識沒有權限（' + escapeHtml(e.error) + '）。請允許麥克風；或把 VAD_CFG.engine 改成 \'gemini\'', 'sys-msg');
        } else if (e.error === 'network' || e.error === 'audio-capture' || e.error === 'language-not-supported') {
            if (Date.now() - brErrShown > 15000) { brErrShown = Date.now(); appendMessage('瀏覽器語音辨識發生問題：' + escapeHtml(e.error) + (e.error === 'network' ? '（Chrome 的辨識要連到 Google，請確認網路）' : ''), 'sys-msg'); }
        }
        // no-speech／aborted：一段時間沒聲音時瀏覽器會自己結束，下面 onend 會重新開
    };
    r.onend = () => {
        brRec = null; brResults = []; brConsumed = { idx: 0, chars: 0 };   // 新的一輪辨識，結果從頭開始算
        if (brWanted) { clearTimeout(brRestartTimer); brRestartTimer = setTimeout(brOpen, 250); }
    };
    brRec = r;
    try { r.start(); } catch (e) { brRec = null; }
}
function brStop() {
    brWanted = false; clearTimeout(brRestartTimer);
    const r = brRec; brRec = null; brResults = []; brConsumed = { idx: 0, chars: 0 };
    if (r) { r.onend = null; r.onresult = null; r.onerror = null; try { r.abort(); } catch (e) {} }
}
// VAD 說完之後：等瀏覽器把最後幾個字辨識完（最後一段已定稿，或文字一小段時間沒再變），再取走
async function brSettle() {
    const t0 = performance.now();
    for (;;) {
        await new Promise(r => setTimeout(r, 40));
        const now = performance.now(), has = brPending() !== '', last = brResults[brResults.length - 1];
        if (has && last && last.final) break;
        if (has && now - brLastAt >= VAD_CFG.settleQuietMs) break;
        if (now - t0 >= VAD_CFG.settleMaxMs) break;
    }
    return brTake();
}
function vadHandleBrowser(endedAt) {
    const input = document.getElementById('user-input');
    const done = () => { vadPending--; vadRefresh(); };
    setState('thinking');
    return brSettle().then(text => {
        if (VAD_CFG.debug) console.log(`[持續聆聽] 瀏覽器辨識：說完後 ${Math.round(performance.now() - endedAt)} ms 拿到文字：${text || '（空）'}`);
        if (!text) { input.value = ''; setState('idle'); done(); return; }
        input.value = text;
        vadSendChain = vadSendChain.then(async () => {
            try {
                for (let w = 0; isProcessingAPI && w < VAD_CFG.maxWaitIdleMs; w += 200) await new Promise(r => setTimeout(r, 200));
                input.value = text;
                await sendMessage();
            } finally { done(); }
        }).catch(() => {});
    });
}

// ---------- 開關 ----------
function vadMakeSegmenter() {
    return new VadSegmenter(VAD_CFG, {
        onStart: () => {
            // 她正在說話（或剛說完還有回音）時偵測到的聲音，多半是她自己的聲音從喇叭傳回麥克風：不處理
            vadIgnoreCurrent = vadSpeaking() || (Date.now() - vadLastSpeaking < VAD_CFG.echoTailMs);
            if (!vadIgnoreCurrent) { if (vadEngine() === 'browser') { brSkipAll(); document.getElementById('user-input').value = ''; } vadSetHearing(true); }
        },
        onRealStart: () => {   // 確認不是雜音的那一刻
            if (VAD_CFG.bargeIn && vadIgnoreCurrent && vadSpeaking()) { vadStopSpeaking(); vadIgnoreCurrent = false; vadSetHearing(true); }
        },
        onMisfire: (info) => {
            const ig = vadIgnoreCurrent; vadIgnoreCurrent = false;
            if (vadEngine() === 'browser') brSkipAll();
            if (ig) return;
            vadSetHearing(false);
            if (vadEngine() === 'browser') document.getElementById('user-input').value = '';
            // 偵測到聲音但太短／太小：不要默默吞掉，讓使用者知道原因
            vadNote = `剛才的聲音太短或太小，當成雜音略過（人聲 ${Math.round(info.speechMs)} ms，最高機率 ${info.peak.toFixed(2)}）。可以講大聲一點，或調低 positiveSpeechThreshold`;
            vadNoteUntil = performance.now() + 4000;
            if (VAD_CFG.debug) console.log('[持續聆聽] ' + vadNote);
        },
        onEnd: (audio, info) => {
            const ig = vadIgnoreCurrent; vadIgnoreCurrent = false;
            if (ig) return;
            const endedAt = performance.now();
            if (VAD_CFG.debug) console.log(`[持續聆聽] VAD 判定說完：有人聲 ${Math.round(info.speechMs)} ms、全長 ${Math.round(info.totalMs)} ms、結尾安靜 ${Math.round(info.silentMs)} ms`);
            vadPending++; vadSetHearing(false);
            if (vadEngine() === 'browser') vadChain = vadChain.then(() => vadHandleBrowser(endedAt)).catch(() => { vadPending = Math.max(0, vadPending - 1); vadRefresh(); });
            else vadChain = vadChain.then(() => vadHandleUtterance(audio, endedAt, info)).catch(() => {});   // 辨識依序處理
        },
    });
}
// 每一格（32ms）呼叫一次
function vadOnFrame(probs, frame) {
    if (!vadSeg) return;
    if (!frame || !frame.length) throw new Error('這個版本的 VAD 套件沒有提供音訊格（onFrameProcessed 缺少第二個參數）');
    const now = performance.now();
    vadFrameMs += frame.length / 16;
    // 檢查頁面是不是太忙：處理進度落後真實時間太多，說完的判斷就會跟著晚
    const lag = (now - vadStartedAt) - vadFrameMs;
    if (VAD_CFG.debug && lag > 1500 && now - vadLastLagWarn > 10000) { vadLastLagWarn = now; console.warn(`[持續聆聽] VAD 處理落後 ${Math.round(lag)} ms：頁面太忙（Live2D／其他分頁），這會讓「說完」的判斷變慢`); }
    vadSeg.feed(probs.isSpeech, frame);
    vadFrames++;
    if (probs.isSpeech >= vadPeakRecent || now - vadPeakAt > 1500) { vadPeakRecent = probs.isSpeech; vadPeakAt = now; }
    if (VAD_CFG.debug && now - vadLastPlaceholder > 120) {          // 即時顯示機率，一眼看出「有沒有聽到、聲音夠不夠大」
        vadLastPlaceholder = now;
        const th = VAD_CFG.positiveSpeechThreshold, inp = document.getElementById('user-input');
        if (vadPending > 0) return;
        if (vadHearing) inp.placeholder = `聽取中…（人聲機率 ${probs.isSpeech.toFixed(2)}，門檻 ${th}）`;
        else if (now < vadNoteUntil) inp.placeholder = vadNote;
        else inp.placeholder = `聽著…（人聲機率 ${probs.isSpeech.toFixed(2)}｜最近最高 ${vadPeakRecent.toFixed(2)}｜門檻 ${th}）`;
    }
}
async function startVad() {
    vadLoading = true; vadRefresh();
    try {
        if (isRecording && recognition) { try { recognition.stop(); } catch (e) {} }   // 原本的「按住說話」先停掉，避免搶麥克風
        await vadLoadScripts();
        vadSeg = vadMakeSegmenter();
        if (!vadInst) {
            vadInst = await vad.MicVAD.new({
                model: VAD_CFG.model,
                baseAssetPath: `https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@${VAD_CFG.vadVersion}/dist/`,
                onnxWASMBasePath: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${VAD_CFG.ortVersion}/dist/`,
                onFrameProcessed: (probs, frame) => { try { vadOnFrame(probs, frame); } catch (e) { stopVad(); appendMessage('持續聆聽已停止：' + escapeHtml(e.message || e), 'sys-msg'); } },
            });
        }
        vadStartedAt = performance.now(); vadFrameMs = 0;
        await vadInst.start();
        vadStartedAt = performance.now(); vadFrameMs = 0;
        vadOn = true; vadFrames = 0;
        if (vadEngine() === 'browser') brStart();
        vadTimer = setInterval(() => { if (vadSpeaking()) vadLastSpeaking = Date.now(); }, 100);
        setTimeout(() => {   // 3 秒內一格音訊都沒收到：麥克風沒有在送聲音
            if (vadOn && vadFrames === 0) appendMessage('持續聆聽已開啟，但 3 秒內沒有收到任何麥克風聲音。請檢查瀏覽器的麥克風權限與系統預設的輸入裝置。', 'sys-msg');
        }, 3000);
    } catch (e) {
        vadOn = false;
        appendMessage('無法啟動持續聆聽：' + escapeHtml(e.message || e) + '（請確認已允許麥克風，且網址是 https 或 localhost）', 'sys-msg');
    } finally {
        vadLoading = false; vadRefresh();
    }
}
function stopVad() {
    if (vadInst) { try { vadInst.pause(); } catch (e) {} }   // pause() 會放掉麥克風
    vadOn = false; vadIgnoreCurrent = false;
    brStop();
    if (vadSeg) vadSeg.reset();
    if (vadTimer) { clearInterval(vadTimer); vadTimer = null; }
    vadSetHearing(false);
}
function toggleVad() {
    if (vadLoading) return;
    if (vadOn) stopVad(); else startVad();
}
