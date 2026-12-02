// Amadeus 前端 - 核心：Live2D 角色、版面、對話、表情、語音、相機
// 這些檔案共用同一個全域範圍，載入順序見 templates/web_amadeus.html

// 從手機／ngrok 連線時，登入過期的話 API 會回 401：直接帶回登入頁
(() => {
    const _fetch = window.fetch.bind(window);
    window.fetch = async (...args) => {
        const res = await _fetch(...args);
        if (res.status === 401 && location.pathname !== '/login') location.href = '/login?next=' + encodeURIComponent(location.pathname);
        return res;
    };
})();

const player = document.getElementById('tts-player');
let currentModel = null;
let audioCtx, analyser, dataArray, sourceNode;

let recognition, isRecording = false, currentAudioSessionId = 0; 
let videoStream = null, videoElement = document.getElementById('camera-stream');
let autoVisionInterval = null, lastImageData = null, isProcessingAPI = false; 

// ==========================================
// 【修正】陀螺儀全域變數與計算函數
// ==========================================
let targetGyroX = 0, targetGyroY = 0;
let currentGyroX = 0, currentGyroY = 0;

function handleOrientation(e) {
    if (e.gamma === null || e.beta === null) return;
    // e.gamma = 左右 (-90 到 90) -> 映射放大至模型的 -30 到 30
    let gamma = Math.max(-45, Math.min(45, e.gamma));
    targetGyroX = (gamma / 45) * 30; 

    // e.beta = 前後仰角 (-180 到 180) -> 扣掉手持基本角度 60 度後，映射放大
    let beta = e.beta - 60; 
    beta = Math.max(-45, Math.min(45, beta));
    targetGyroY = (beta / 45) * 30;
}
// ==========================================

const localReactions = {
    head: [
        { jp: "えっ、いま頭をなでた？ 画面越しでも、ちゃんと伝わるものなのね。", zh: "咦，你剛剛摸我的頭？隔著螢幕也真的傳得過來呢。", expr: "curious" },
        { jp: "こ、子供扱いしないでよ。…でも、ちょっと興味深いわ。", zh: "別、別把我當小孩子啦。…不過，還滿有意思的。", expr: "shy" },
        { jp: "もう一回やってみて。反応を記録しておきたいの。", zh: "再摸一次看看。我想把反應記錄下來。", expr: "smug" }
    ],
    mouth: [
        { jp: "ちょっと、どこ触ってるのよ！ …って、画面だから触られたことになるのかしら？", zh: "喂，你在摸哪裡啦！…不對，隔著螢幕這樣算被摸到嗎？", expr: "pout" },
        { jp: "ば、バカ岡部！ びっくりしたじゃない。", zh: "笨、笨蛋岡部！嚇我一跳耶。", expr: "surprised" }
    ],
    body: [
        { jp: "ひゃっ！ …ただの接触センサーの入力なのに、どうして慌てちゃうのかしら。", zh: "呀！…明明只是觸控感測器的輸入，我為什麼會慌張呢。", expr: "surprised" },
        { jp: "セクハラよ、それ。…でも、データとしては面白いサンプルね。", zh: "那算性騷擾喔。…不過當成資料倒是個有趣的樣本。", expr: "pout" }
    ]
};

// ==========================================
// 表情層：在每一格畫面「最後」才疊上去，所以不會被待機動作蓋掉，也保留眨眼與自然晃動
// [參數, 數值, 方式]  a=在目前數值上再加　m=乘上（眼睛張開程度）　s=直接指定
// 這個模型能看出變化的只有：眼珠方向、眼皮、笑眼、嘴形、頭的歪斜/點頭（臉紅、閃亮眼等參數在這個皮膚上沒有效果）
// ==========================================
const FACE_GAIN = 1.6;   // 表情總強度：1 = 原本、1.6 = 加強（想更誇張就調大，想收斂就調小）
const NOSMILE = [['EYE_L_SMILE', 0, 's'], ['EYE_R_SMILE', 0, 's']];   // 避免待機動作中途冒出笑眼，跟這個表情打架
const FACE_DEFS = {
    smile:     [['MOUTH_FORM', 1, 's'], ['EYE_L_OPEN', .92, 'm'], ['EYE_R_OPEN', .92, 'm'], ['ANGLE_Z', 3, 'a']].concat(NOSMILE),
    happy:     [['EYE_L_OPEN', 0, 'm'], ['EYE_R_OPEN', 0, 'm'], ['EYE_L_SMILE', 1, 's'], ['EYE_R_SMILE', 1, 's'], ['MOUTH_FORM', 1, 's'], ['ANGLE_Z', 5, 'a'], ['ANGLE_Y', -3, 'a']],
    excited:   [['ANGLE_Y', -6, 'a'], ['EYE_BALL_Y', .35, 'a'], ['MOUTH_FORM', 1, 's'], ['ANGLE_Z', 7, 'a']].concat(NOSMILE),
    curious:   [['ANGLE_Z', 12, 'a'], ['ANGLE_Y', -5, 'a'], ['EYE_BALL_X', .35, 'a'], ['EYE_BALL_Y', .35, 'a'], ['MOUTH_FORM', .4, 's']].concat(NOSMILE),
    surprised: [['ANGLE_Y', -7, 'a'], ['EYE_BALL_Y', .3, 's'], ['EYE_BALL_X', 0, 's'], ['MOUTH_FORM', -.2, 's']].concat(NOSMILE),
    thinking:  [['EYE_BALL_X', .65, 's'], ['EYE_BALL_Y', .7, 's'], ['ANGLE_Z', -7, 'a'], ['ANGLE_X', 6, 'a'], ['MOUTH_FORM', -.3, 's'], ['EYE_L_OPEN', .9, 'm'], ['EYE_R_OPEN', .9, 'm']].concat(NOSMILE),
    smug:      [['EYE_L_OPEN', .6, 'm'], ['EYE_R_OPEN', .6, 'm'], ['MOUTH_FORM', 1, 's'], ['EYE_BALL_X', .5, 's'], ['ANGLE_Z', 6, 'a'], ['ANGLE_Y', 3, 'a']].concat(NOSMILE),
    pout:      [['MOUTH_FORM', -1, 's'], ['EYE_L_OPEN', .75, 'm'], ['EYE_R_OPEN', .75, 'm'], ['EYE_BALL_X', -.8, 's'], ['ANGLE_X', -10, 'a'], ['ANGLE_Z', -3, 'a']].concat(NOSMILE),
    shy:       [['EYE_BALL_X', -.75, 's'], ['EYE_BALL_Y', -.4, 's'], ['ANGLE_X', -9, 'a'], ['ANGLE_Z', -6, 'a'], ['ANGLE_Y', -6, 'a'], ['MOUTH_FORM', .1, 's'], ['EYE_L_OPEN', .85, 'm'], ['EYE_R_OPEN', .85, 'm']].concat(NOSMILE),
    sad:       [['MOUTH_FORM', -1, 's'], ['EYE_L_OPEN', .8, 'm'], ['EYE_R_OPEN', .8, 'm'], ['EYE_BALL_Y', -.5, 's'], ['ANGLE_Y', -8, 'a'], ['ANGLE_Z', -4, 'a']].concat(NOSMILE),
    worried:   [['MOUTH_FORM', -0.6, 's'], ['EYE_BALL_X', -0.4, 's'], ['EYE_BALL_Y', -0.25, 's'], ['ANGLE_Z', -8, 'a'], ['ANGLE_Y', -4, 'a'], ['EYE_L_OPEN', .9, 'm'], ['EYE_R_OPEN', .9, 'm']].concat(NOSMILE),
    resigned:  [['EYE_L_OPEN', .6, 'm'], ['EYE_R_OPEN', .6, 'm'], ['MOUTH_FORM', -0.2, 's'], ['EYE_BALL_X', -0.5, 's'], ['EYE_BALL_Y', 0.3, 's'], ['ANGLE_Z', 4, 'a'], ['ANGLE_Y', -3, 'a']].concat(NOSMILE),
    wink:      [['EYE_L_OPEN', 0, 'm'], ['MOUTH_FORM', 1, 's'], ['ANGLE_Z', 7, 'a']].concat(NOSMILE)
};
const EXPR_ALIAS = { f02: 'pout', f03: 'shy', f04: 'thinking' };   // 舊代號相容
// 搭配表情的小動作（沒列出的表情＝不另外做動作，保持自然待機）
const MOTION_FOR = { f01: 'tap_body', smile: 'tap_body', happy: 'tap_body', excited: 'tap_body', wink: 'tap_body', smug: 'tap_body',
                     pout: 'flick_head', shy: 'pinch_in', surprised: 'shake' };
const faceLayers = [];        // 目前作用中的表情（切換時舊的淡出、新的淡入）
let faceLastT = 0, exprResetTimer = null;

function setFace(name) {
    name = EXPR_ALIAS[name] || name;
    faceLayers.forEach(l => { l.target = 0; });
    if (FACE_DEFS[name]) faceLayers.push({ name: name, def: FACE_DEFS[name], w: 0, target: 1 });
}
function faceUpdate() {       // 每一格畫面、模型更新前呼叫
    const now = performance.now(), step = Math.min(100, now - (faceLastT || now)) / 420;
    faceLastT = now;
    if (!faceLayers.length || !currentModel) return;
    const core = currentModel.internalModel.coreModel;
    for (let i = faceLayers.length - 1; i >= 0; i--) {
        const L = faceLayers[i];
        L.w += clamp(L.target - L.w, -step, step);
        if (L.target === 0 && L.w <= 0.001) faceLayers.splice(i, 1);
    }
    faceLayers.forEach(L => {
        const w = L.w * L.w * (3 - 2 * L.w);
        L.def.forEach(p => {
            const id = 'PARAM_' + p[0], cur = core.getParamFloat(id);
            if (p[2] === 'a') core.setParamFloat(id, cur + p[1] * FACE_GAIN * w);
            else if (p[2] === 'm') core.setParamFloat(id, cur * (1 + (clamp(1 + (p[1] - 1) * FACE_GAIN, 0, 1.2) - 1) * w));
            else core.setParamFloat(id, cur * (1 - w) + clamp(p[1] * FACE_GAIN, -1, 1) * w);
        });
    });
}
function applyExpression(name) {
    if (!currentModel || !name) return;
    name = EXPR_ALIAS[name] || name;
    clearTimeout(exprResetTimer);
    setFace(name);
    const motion = MOTION_FOR[name];
    if (motion) { try { currentModel.motion(motion); } catch (err) {} }
}
function scheduleExpressionReset() {   // 說完話幾秒後，臉回到平靜
    clearTimeout(exprResetTimer);
    exprResetTimer = setTimeout(() => setFace('f01'), 3500);
}

function triggerLocalReaction(partName, partType) {
    const lines = localReactions[partType];
    const choice = lines[Math.floor(Math.random() * lines.length)];

    appendMessage(`你伸手觸摸了她的${partName}`, 'sys-msg');
    const html = `<div class='script-block'><span class='zh-trans'>${choice.zh}</span><span class='jp-text'>${choice.jp}</span></div>`;
    appendMessage(html, 'ai-msg');

    const queue = [{
        expression: choice.expr,
        sentences: [choice.jp]
    }];
    playAudioQueue(queue);
}

const STATE_TEXT = { idle: '待機中', thinking: '思考中', speaking: '說話中', listening: '聆聽中', focus: '專心模式' };
function setState(kind) {
    const el = document.getElementById('state');
    if (!el) return;
    if (kind === 'idle' && watch.focus) kind = 'focus';
    duckMusic(kind === 'speaking' || kind === 'listening');
    el.dataset.state = kind;
    el.querySelector('span').textContent = STATE_TEXT[kind] || kind;
}
function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function showTyping() {
    if (document.getElementById('typing')) return;
    const box = document.getElementById('chat-box');
    box.insertAdjacentHTML('beforeend', '<div id="typing" class="msg ai-msg"><span class="dots"><i></i><i></i><i></i></span></div>');
    box.scrollTop = box.scrollHeight;
}
function hideTyping() { const t = document.getElementById('typing'); if (t) t.remove(); }

async function toggleCamera() {
    const camBtn = document.getElementById('cam-btn');
    const camContainer = document.getElementById('camera-container');
    if (videoStream) {
        if (autoVisionInterval) toggleAutoVision(); 
        videoStream.getTracks().forEach(track => track.stop());
        videoStream = null;
        camContainer.style.display = 'none';
        camBtn.classList.remove('camera-active');
    } else {
        try {
            videoStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); 
            videoElement.srcObject = videoStream;
            camContainer.style.display = 'block';
            camBtn.classList.add('camera-active');
        } catch (err) {
            try { videoStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } }); videoElement.srcObject = videoStream; camContainer.style.display = 'block'; camBtn.classList.add('camera-active'); } catch (e) { alert("無法啟動相機！請確認權限。"); }
        }
    }
}

function toggleAutoVision() {
    const eyeBtn = document.getElementById('eye-btn');
    if (autoVisionInterval) {
        clearInterval(autoVisionInterval);
        autoVisionInterval = null;
        eyeBtn.classList.remove('eye-active');
        appendMessage("[系統提示] 自動觀察模式已關閉。", "sys-msg");
    } else {
        if (!videoStream) return alert("請先開啟 📷 相機！");
        eyeBtn.classList.add('eye-active');
        appendMessage("[系統提示] 👁️ 自動觀察模式啟動！將物品放入鏡頭前，Amadeus 會自動反應。", "sys-msg");
        const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64;
        const ctx = canvas.getContext('2d'); ctx.drawImage(videoElement, 0, 0, 64, 64);
        lastImageData = ctx.getImageData(0, 0, 64, 64).data;
        autoVisionInterval = setInterval(checkFrameChange, 2000); 
    }
}

async function checkFrameChange() {
    if (isProcessingAPI || !videoStream || !player.paused) return; 
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64;
    const ctx = canvas.getContext('2d'); ctx.drawImage(videoElement, 0, 0, 64, 64);
    const currentData = ctx.getImageData(0, 0, 64, 64).data;
    let diff = 0;
    for (let i = 0; i < currentData.length; i += 4) {
        diff += Math.abs(currentData[i] - lastImageData[i]); diff += Math.abs(currentData[i+1] - lastImageData[i+1]); diff += Math.abs(currentData[i+2] - lastImageData[i+2]); 
    }
    if ((diff / (64 * 64 * 3 * 255)) > 0.08) { 
        isProcessingAPI = true; 
        await sendMessage(captureFrame(), "（系統自動偵測到畫面改變）妳看看這有什麼變化？");
        isProcessingAPI = false; 
    }
    lastImageData = currentData; 
}

function captureFrame() {
    if (!videoStream) return null; 
    const canvas = document.createElement('canvas'); canvas.width = videoElement.videoWidth; canvas.height = videoElement.videoHeight;
    const ctx = canvas.getContext('2d'); ctx.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
}

if ('webkitSpeechRecognition' in window || 'SpeechRecognition' in window) {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    recognition = new SpeechRecognition(); recognition.continuous = false; recognition.interimResults = true; recognition.lang = 'zh-TW';       
    recognition.onstart = function() { isRecording = true; document.getElementById('mic-btn').classList.add('recording'); document.getElementById('user-input').placeholder = '聽取中...'; setState('listening'); };
    recognition.onresult = function(event) {
        let interimTranscript = '', finalTranscript = '';
        for (let i = event.resultIndex; i < event.results.length; ++i) {
            if (event.results[i].isFinal) finalTranscript += event.results[i][0].transcript;
            else interimTranscript += event.results[i][0].transcript;
        }
        document.getElementById('user-input').value = finalTranscript || interimTranscript;
    };
    recognition.onend = function() {
        isRecording = false; document.getElementById('mic-btn').classList.remove('recording'); document.getElementById('user-input').placeholder = '輸入或說話...'; setState('idle');
        if (document.getElementById('user-input').value.trim() !== '') sendMessage();
    };
    recognition.onerror = function() { isRecording = false; document.getElementById('mic-btn').classList.remove('recording'); setState('idle'); };
}

function toggleMic() {
    if (typeof vadOn !== 'undefined' && vadOn) { stopVad(); return; }   // 持續聆聽開著時，按麥克風＝把它關掉（見 09-vad.js）
    if (!recognition) return alert("瀏覽器不支援語音輸入。");
    if (isRecording) { recognition.stop(); } else {
        currentAudioSessionId++; player.pause(); player.currentTime = 0; duckVideo(false);
        if (currentModel) currentModel.internalModel.coreModel.setParamFloat("PARAM_MOUTH_OPEN_Y", 0);
        document.getElementById('user-input').value = ''; recognition.start();
    }
}

// 角色在模型畫布(1920x1980)中實際可見的範圍（實測值）。若更換模型，請重新量測這四個數字。
const MODEL_CHAR = { x0: 976, x1: 1857, y0: 457, y1: 1959 };
const SWAY_X = 40;   // 左右多留的擺動餘裕（模型單位）
const DESKTOP_MQ = window.matchMedia('(min-width: 700px) and (min-aspect-ratio: 115/100)');
let charRect = null;          // 角色目前在螢幕上的範圍，供點擊判斷使用
let relayout = function() {};

async function loadLive2D() {
    window.PIXI = PIXI; PIXI.live2d.SoundManager.volume = 0;
    PIXI.settings.FAIL_IF_MAJOR_PERFORMANCE_CAVEAT = false;   // 沒有顯示卡加速時也能執行
    const app = new PIXI.Application({ view: document.getElementById('live2d-canvas'), transparent: true, autoStart: true, resizeTo: window, resolution: window.devicePixelRatio || 1, autoDensity: true });
    try {
        const model = await PIXI.live2d.Live2DModel.from('/static/kurisu/kurisu.model.json', { autoLoadPose: false });
        app.stage.addChild(model);
        model.anchor.set(0, 0);
        currentModel = model;
        try { model.internalModel.on('beforeModelUpdate', faceUpdate); } catch (err) { console.error('表情層無法啟用:', err); }

        // 依「實際介面面板的位置」算出舞台範圍，把角色放在正中央，且不被任何介面遮住
        function layoutStage() {
            const W = window.innerWidth, H = window.innerHeight, GAP = 16;
            const el = id => document.getElementById(id);
            const cw = (MODEL_CHAR.x1 - MODEL_CHAR.x0) + SWAY_X * 2, ch = MODEL_CHAR.y1 - MODEL_CHAR.y0;
            let s, cx, bottom;
            if (document.body.classList.contains('watch') && wl) {
                // 一起看模式：位置與大小由使用者決定（拖曳、滾輪、滑桿）
                s = (wl.char.fh * H) / ch; cx = wl.char.fx * W; bottom = wl.char.fy * H;
            } else {
                // 一般模式：依「實際介面面板的位置」算出舞台範圍，把角色放在正中央，且不被任何介面遮住
                let top, halfW;
                if (DESKTOP_MQ.matches) {
                    const left = el('side-left').getBoundingClientRect();
                    const right = el('chat-panel').getBoundingClientRect();
                    halfW = Math.min(W / 2 - left.right, right.left - W / 2) - GAP;   // 兩側對稱，角色維持在正中央
                    top = H * 0.05; bottom = H;
                } else {
                    const brand = el('brand').getBoundingClientRect();
                    let dockTop = el('chat-panel').getBoundingClientRect().top;
                    const cam = el('camera-container');
                    if (getComputedStyle(cam).display !== 'none') dockTop = Math.min(dockTop, cam.getBoundingClientRect().top);
                    halfW = W / 2 - 6; top = brand.bottom + 6; bottom = dockTop - 4;
                }
                s = Math.max(0.05, Math.min((bottom - top) / ch, (halfW * 2) / cw));
                cx = W / 2;
            }
            model.scale.set(s);
            model.x = cx - ((MODEL_CHAR.x0 + MODEL_CHAR.x1) / 2) * s;
            model.y = bottom - MODEL_CHAR.y1 * s + 2;      // 半身像的底邊貼齊舞台底部
            charRect = { x: model.x + MODEL_CHAR.x0 * s, y: model.y + MODEL_CHAR.y0 * s, w: (MODEL_CHAR.x1 - MODEL_CHAR.x0) * s, h: ch * s };

            const root = document.documentElement.style;
            root.setProperty('--cx', (charRect.x + charRect.w / 2) + 'px');
            root.setProperty('--cy', (charRect.y + charRect.h * 0.45) + 'px');
            root.setProperty('--ring', Math.min(charRect.h * 0.8, W * 0.95) + 'px');

            const grab = el('char-grab');
            grab.style.left = charRect.x + 'px'; grab.style.top = charRect.y + 'px';
            grab.style.width = charRect.w + 'px'; grab.style.height = charRect.h + 'px';
        }
        relayout = layoutStage;
        layoutStage();
        window.addEventListener('resize', layoutStage);
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(layoutStage);
        if ('ResizeObserver' in window) {
            const ro = new ResizeObserver(() => requestAnimationFrame(layoutStage));
            ['brand', 'camera-container', 'chat-panel'].forEach(id => ro.observe(document.getElementById(id)));
        }

        window.addEventListener('pointermove', (e) => { if (currentModel) currentModel.focus(e.clientX, e.clientY); });

        model.interactive = true;
        model.buttonMode = true;

        model.on('pointerdown', (e) => { const p = e.data.global; handleCharTap(p.x, p.y); });
    } catch(e) {
        console.error('Live2D 模型載入失敗:', e);
        appendMessage('角色模型載入失敗，請確認 static/kurisu 資料夾在 web_amadeus.py 旁邊。', 'sys-msg');
    }
}

// 角色點擊判斷（一般模式由模型事件觸發；一起看模式由角色外框觸發）
function handleCharTap(x, y) {
    if (!currentModel || !charRect) return;
    if (x < charRect.x || x > charRect.x + charRect.w || y < charRect.y || y > charRect.y + charRect.h) return;
    const isBusy = isProcessingAPI || !player.paused;
    const t = (y - charRect.y) / charRect.h;   // 0=頭頂 1=半身底部
    if (t < 0.30) {
        currentModel.motion('flick_head');
        if (!isBusy) triggerLocalReaction("頭頂", "head");
    } else if (t < 0.55) {
        currentModel.motion('tap_body');
        if (!isBusy) triggerLocalReaction("臉頰", "mouth");
    } else {
        currentModel.motion('shake');
        if (!isBusy) triggerLocalReaction("身體", "body");
    }
}
