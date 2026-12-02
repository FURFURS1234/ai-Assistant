// Amadeus 前端 - 一起看 YouTube 影片
// 這些檔案共用同一個全域範圍，載入順序見 templates/web_amadeus.html

// ==========================================
// 一起看 YouTube 影片
// ==========================================
const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const WL_KEY = 'amadeusWatchLayout';
const watch = { active: false, ytPlayer: null, ready: false, videoId: null, title: '', source: 'transcript',
                focus: false, focusFromT: 0, lastReactT: 0, prevT: 0, interval: 45, busy: false, prevVol: null, ended: false, tick: null };
let wl = null;            // 版面（全部以螢幕比例儲存，視窗大小改變也不會跑掉）
let ytApiPromise = null;

function parseVideoId(str) {
    str = (str || '').trim();
    const ok = s => (/^[A-Za-z0-9_-]{11}$/.test(s) ? s : null);
    if (ok(str)) return str;
    try {
        const u = new URL(str.indexOf('http') === 0 ? str : 'https://' + str);
        if (u.hostname === 'youtu.be') return ok(u.pathname.slice(1).split('/')[0]);
        if (u.hostname.indexOf('youtube.com') >= 0 || u.hostname.indexOf('youtube-nocookie.com') >= 0) {
            const v = u.searchParams.get('v');
            if (v) return ok(v);
            const parts = u.pathname.split('/').filter(Boolean);
            if (['shorts', 'embed', 'live', 'v'].indexOf(parts[0]) >= 0) return ok(parts[1] || '');
        }
    } catch (e) {}
    return null;
}

function loadYT() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (!ytApiPromise) {
        ytApiPromise = new Promise((resolve, reject) => {
            window.onYouTubeIframeAPIReady = () => resolve();
            const s = document.createElement('script');
            s.src = 'https://www.youtube.com/iframe_api';
            s.onerror = () => { ytApiPromise = null; reject(new Error('無法載入 YouTube 播放器，請確認網路。')); };
            document.head.appendChild(s);
        });
    }
    return ytApiPromise;
}

function curT() { try { return watch.ready ? watch.ytPlayer.getCurrentTime() : 0; } catch (e) { return 0; } }

// ---------- 版面 ----------
function loadWlAll() { try { return JSON.parse(localStorage.getItem(WL_KEY) || '{}'); } catch (e) { return {}; } }
function saveWl() { try { const all = loadWlAll(); all[DESKTOP_MQ.matches ? 'd' : 'm'] = wl; localStorage.setItem(WL_KEY, JSON.stringify(all)); } catch (e) {} }

function defaultWl() {
    const W = window.innerWidth, H = window.innerHeight, gap = 16, BAR = 40;   // BAR＝影片標題列高度
    const cr = $('chat-panel').getBoundingClientRect();
    const ratio = ((MODEL_CHAR.x1 - MODEL_CHAR.x0) + SWAY_X * 2) / (MODEL_CHAR.y1 - MODEL_CHAR.y0);   // 角色寬/高
    if (DESKTOP_MQ.matches) {
        const sRight = cr.left - gap;
        const vw = (sRight - gap) * 0.68, vTop = 60;
        const regionL = gap + vw + gap, regionW = sRight - regionL;
        const fh = Math.max(0.2, Math.min(0.62, (regionW * 0.96) / (ratio * H)));
        return { video: { x: gap / W, y: vTop / H, w: vw / W }, char: { fx: (regionL + regionW / 2) / W, fy: 1, fh: fh } };
    }
    const brand = $('brand').getBoundingClientRect();
    const vTop = brand.bottom + 6, vw = W - 16, vh = vw * 9 / 16 + BAR;
    const stageTop = vTop + vh + 4, stageBottom = cr.top - 4;
    const fh = Math.max(0.15, Math.min((stageBottom - stageTop) / H, (W * 0.92) / (ratio * H), 0.62));
    return { video: { x: 8 / W, y: vTop / H, w: vw / W }, char: { fx: 0.5, fy: stageBottom / H, fh: fh } };
}

function syncSliders() {
    if (!wl) return;
    $('o-video').textContent = Math.round(wl.video.w * 100) + '%'; $('o-char').textContent = Math.round(wl.char.fh * 100) + '%';
    const a = $('sl-video'), b = $('sl-char');
    if (document.activeElement !== a) a.value = Math.round(wl.video.w * 100);
    if (document.activeElement !== b) b.value = Math.round(wl.char.fh * 100);
}

function applyWatchLayout() {
    if (!wl) return;
    const W = window.innerWidth, H = window.innerHeight;
    const w = clamp(wl.video.w * W, 220, W);
    const win = $('video-win');
    win.style.width = w + 'px';
    win.style.left = clamp(wl.video.x * W, 90 - w, W - 90) + 'px';
    win.style.top = clamp(wl.video.y * H, 0, H - 40) + 'px';
    relayout();
    syncSliders();
}

function scaleChar(fh) {   // 以角色中心為基準縮放
    if (!wl) return;
    fh = clamp(fh, 0.12, 1.3);
    const c = wl.char, mid = c.fy - c.fh / 2;
    c.fh = fh; c.fy = mid + fh / 2;
    relayout(); syncSliders(); saveWl();
}

function resetWatchLayout() { wl = defaultWl(); applyWatchLayout(); saveWl(); }

// ---------- 對話框與設定 ----------
function openWatchDialog() {
    $('watch-pop').style.display = 'none';
    $('watch-msg').textContent = '';
    $('watch-dialog').classList.add('open');
    renderWatchRecent(); updateWatchPreview();
    setTimeout(() => $('watch-url').focus(), 50);
}
function closeWatchDialog() { $('watch-dialog').classList.remove('open'); }
function onWatchBtn() { if (watch.active) exitWatchMode(); else openWatchDialog(); }

function toggleWatchPop() {
    const pop = $('watch-pop');
    if (pop.style.display === 'block') { pop.style.display = 'none'; return; }
    const r = $('gear-btn').getBoundingClientRect();
    pop.style.display = 'block';
    pop.style.left = clamp(r.right - 240, 8, window.innerWidth - 248) + 'px';
    pop.style.top = clamp(r.bottom + 6, 8, Math.max(8, window.innerHeight - pop.offsetHeight - 8)) + 'px';
    syncSliders();
}

async function startWatch() {
    const vid = parseVideoId($('watch-url').value);
    const msg = $('watch-msg'), go = $('wd-go');
    if (!vid) { msg.textContent = '看不出這是 YouTube 連結，請再確認一次。'; return; }
    msg.textContent = '載入中⋯⋯（正在取得字幕）';
    go.disabled = true; go.classList.add('busy');
    try {
        const [res] = await Promise.all([
            fetch('/api/watch/load', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ video_id: vid }) }),
            loadYT()
        ]);
        const info = await res.json();
        if (info.error) throw new Error(info.error);
        closeWatchDialog();
        if (watch.active) await leaveWatch(true);
        await enterWatchMode(vid, info);
    } catch (e) {
        msg.textContent = (e && e.message) ? e.message : '載入失敗，請再試一次。';
    } finally {
        go.disabled = false; go.classList.remove('busy');
    }
}

// ---------- 進入 / 離開 ----------
function createPlayer(videoId) {
    return new Promise(resolve => {
        watch.ready = false;
        $('vw-body').innerHTML = '<div id="yt-holder"></div>';
        watch.ytPlayer = new YT.Player('yt-holder', {
            videoId: videoId, width: '100%', height: '100%',
            playerVars: { playsinline: 1, rel: 0, modestbranding: 1, origin: location.origin },
            events: {
                onReady: e => { watch.ready = true; try { e.target.playVideo(); } catch (err) {} resolve(); },
                onStateChange: onYTState,
                onError: () => appendMessage('這部影片無法在這裡播放（擁有者可能不允許嵌入）。請換一部試試。', 'sys-msg')
            }
        });
    });
}

async function enterWatchMode(videoId, info) {
    Object.assign(watch, { videoId: videoId, title: info.title || 'YouTube 影片', source: info.source, focus: false, ended: false, lastReactT: 0, prevT: 0, busy: false, active: true });
    $('focus-btn').classList.remove('on');
    $('watch-btn').classList.add('watch-on');
    document.body.classList.add('watch');
    music.resumeAfterWatch = music.playing; if (music.playing) musicPause();   // 看影片時先暫停背景音樂
    const saved = loadWlAll()[DESKTOP_MQ.matches ? 'd' : 'm'];
    wl = (saved && saved.video && saved.char) ? saved : defaultWl();
    $('vw-title').textContent = watch.title;
    watchRecentAdd(videoId, watch.title);
    applyWatchLayout();
    await createPlayer(videoId);
    watch.tick = setInterval(watchTick, 1000);
    appendMessage('開始一起看《' + escapeHtml(watch.title) + '》。按 C 可以進入專心模式。', 'sys-msg');
    if (info.note) appendMessage(escapeHtml(info.note), 'sys-msg');
    setState('idle');
    watchReact('start', 0, 0);
}

async function leaveWatch(silent) {
    clearInterval(watch.tick); watch.tick = null;
    duckVideo(false);
    watch.active = false; watch.focus = false;
    try { watch.ytPlayer.destroy(); } catch (e) {}
    watch.ytPlayer = null; watch.ready = false;
    $('vw-body').innerHTML = '<div id="yt-holder"></div>';
    $('watch-pop').style.display = 'none';
    $('watch-btn').classList.remove('watch-on');
    document.body.classList.remove('watch'); document.body.classList.remove('focus-on');
    if (music.resumeAfterWatch) { music.resumeAfterWatch = false; musicPlay(); }
    setState('idle'); relayout();
    if (!silent) appendMessage('一起看結束了。', 'sys-msg');
}
function exitWatchMode() { if (watch.active) leaveWatch(false); }

// ---------- 專心模式 ----------
function toggleFocus(force, ended) {
    if (!watch.active) return;
    const on = (typeof force === 'boolean') ? force : !watch.focus;
    if (on === watch.focus) return;
    watch.focus = on;
    $('focus-btn').classList.toggle('on', on);
    document.body.classList.toggle('focus-on', on);
    if (on) {
        watch.focusFromT = curT();
        currentAudioSessionId++; player.pause(); player.currentTime = 0;   // 她正在說的話先停下來
        if (currentModel) currentModel.internalModel.coreModel.setParamFloat("PARAM_MOUTH_OPEN_Y", 0);
        duckVideo(false);
        setState('focus');
        appendMessage('專心模式：她不會主動插話，但會默默記住內容。再按一次 C，她就會從這裡開始聊。', 'sys-msg');
    } else {
        setState('idle');
        appendMessage('專心模式結束。', 'sys-msg');
        watchReact('recap', watch.focusFromT, curT(), !!ended);
    }
}

// ---------- 一起看的節奏 ----------
function onYTState(e) {
    if (e.data === 1) watch.ended = false;
    if (e.data === 0 && !watch.ended) {   // 播完
        watch.ended = true;
        const t = curT();
        if (watch.focus) toggleFocus(false, true);
        else watchReact('recap', Math.max(0, t - 120), t, true);
    }
}

function watchTick() {
    if (!watch.active || !watch.ready) return;
    let st; try { st = watch.ytPlayer.getPlayerState(); } catch (e) { return; }
    const t = curT();
    if (Math.abs(t - watch.prevT) > 5) watch.lastReactT = t;   // 拖拉進度條：不去評論被跳過的部分
    watch.prevT = t;
    if (watch.focus || st !== 1 || watch.busy) return;
    if (t - watch.lastReactT < watch.interval) return;
    if (isProcessingAPI || !player.paused || isRecording || $('user-input').value.trim() !== '') return;
    watchReact('live', watch.lastReactT, t);
}

async function watchReact(mode, from, to, ended) {
    if (mode === 'live' && watch.busy) return;
    watch.busy = true;
    const loud = mode !== 'live';
    if (mode === 'live') watch.lastReactT = to;
    else { setState('thinking'); showTyping(); }
    try {
        const res = await fetch('/api/watch/react', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ mode: mode, since: from, t: to, ended: !!ended }) });
        const data = await res.json();
        if (loud) { hideTyping(); }
        if (data.error) { if (loud) { appendMessage('系統錯誤: ' + escapeHtml(data.error), 'sys-msg'); setState('idle'); } return; }
        if (data.skip) { if (loud) setState('idle'); return; }
        if (mode === 'live' && (watch.focus || isProcessingAPI || !player.paused)) return;   // 等待期間情況變了就不說了
        appendMessage(data.reply, 'ai-msg');
        playAudioQueue(data.queue);
    } catch (err) {
        if (loud) { hideTyping(); setState('idle'); appendMessage('連線失敗，請確認伺服器仍在執行。', 'sys-msg'); }
    } finally {
        watch.busy = false;
    }
}

// 她說話時，把影片音量壓低，說完再還原
function duckVideo(on) {
    try {
        const p = watch.ytPlayer;
        if (!watch.active || !watch.ready || !p) return;
        if (on) { if (watch.prevVol === null) { watch.prevVol = p.getVolume(); p.setVolume(Math.min(25, watch.prevVol)); } }
        else if (watch.prevVol !== null) { p.setVolume(watch.prevVol); watch.prevVol = null; }
    } catch (e) {}
}

// ---------- 拖曳與縮放 ----------
function initCharGrab() {
    const g = $('char-grab'), pts = new Map();
    let moved = 0, startDist = 0, startFh = 0;
    const pinchDist = () => { const a = Array.from(pts.values()); return Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); };
    g.addEventListener('pointerdown', e => {
        g.setPointerCapture(e.pointerId);
        pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        moved = 0;
        if (pts.size === 2) { startDist = pinchDist(); startFh = wl.char.fh; }
    });
    g.addEventListener('pointermove', e => {
        const p = pts.get(e.pointerId);
        if (!p || !wl) return;
        const dx = e.clientX - p.x, dy = e.clientY - p.y;
        p.x = e.clientX; p.y = e.clientY;
        if (pts.size >= 2) { moved = 99; if (startDist > 0) scaleChar(startFh * pinchDist() / startDist); return; }
        moved += Math.abs(dx) + Math.abs(dy);
        wl.char.fx = clamp(wl.char.fx + dx / window.innerWidth, 0, 1);
        wl.char.fy = clamp(wl.char.fy + dy / window.innerHeight, 0.25, 1.6);
        relayout();
    });
    const end = e => {
        if (!pts.has(e.pointerId)) return;
        const single = pts.size === 1;
        pts.delete(e.pointerId);
        if (single && moved < 6 && e.type === 'pointerup') handleCharTap(e.clientX, e.clientY);   // 沒有拖動＝單純點她
        saveWl();
    };
    g.addEventListener('pointerup', end);
    g.addEventListener('pointercancel', end);
    g.addEventListener('wheel', e => { e.preventDefault(); if (wl) scaleChar(wl.char.fh * (e.deltaY < 0 ? 1.06 : 1 / 1.06)); }, { passive: false });
}

function initVideoWin() {
    const bar = $('vw-bar'), rz = $('vw-resize');
    let mode = null, sx = 0, sy = 0, ox = 0, oy = 0, ow = 0;
    const start = (e, m) => {
        if (!wl) return;
        e.preventDefault(); mode = m;
        sx = e.clientX; sy = e.clientY;
        ox = wl.video.x * window.innerWidth; oy = wl.video.y * window.innerHeight; ow = wl.video.w * window.innerWidth;
        document.body.classList.add('dragging');
        e.currentTarget.setPointerCapture(e.pointerId);
    };
    const move = e => {
        if (!mode) return;
        const dx = e.clientX - sx, dy = e.clientY - sy;
        if (mode === 'move') { wl.video.x = (ox + dx) / window.innerWidth; wl.video.y = (oy + dy) / window.innerHeight; }
        else { wl.video.w = clamp((ow + Math.max(dx, dy * 16 / 9)) / window.innerWidth, 0.2, 0.98); }
        applyWatchLayout();
    };
    const up = () => { if (!mode) return; mode = null; document.body.classList.remove('dragging'); saveWl(); };
    bar.addEventListener('pointerdown', e => { if (e.target.closest('button')) return; start(e, 'move'); });
    rz.addEventListener('pointerdown', e => start(e, 'size'));
    [bar, rz].forEach(el => { el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); });
}

const WR_KEY = 'amadeusWatchRecent';
function watchRecentLoad() { try { const a = JSON.parse(localStorage.getItem(WR_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
function watchRecentAdd(id, title) {
    const list = watchRecentLoad().filter(x => x.id !== id);
    list.unshift({ id: id, title: title || id });
    try { localStorage.setItem(WR_KEY, JSON.stringify(list.slice(0, 5))); } catch (e) {}
}
function renderWatchRecent() {
    const list = watchRecentLoad();
    $('wd-recent').innerHTML = list.length ? '<h3>最近看過</h3>' + list.map(x => '<button data-id="' + escapeHtml(x.id) + '"><img src="https://i.ytimg.com/vi/' + escapeHtml(x.id) + '/mqdefault.jpg" alt="" onerror="this.remove()"><span>' + escapeHtml(x.title) + '</span></button>').join('') : '';
}
function updateWatchPreview() {
    const id = parseVideoId($('watch-url').value);
    $('wd-preview').classList.toggle('show', !!id);
    if (id) { $('wd-thumb').src = 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg'; $('wd-pid').textContent = '影片 ' + id; }
    $('watch-msg').textContent = '';
}
function segSync() { const v = $('sel-talk').value; document.querySelectorAll('#seg-talk button').forEach(b => b.classList.toggle('on', b.dataset.v === v)); }

function initWatchUI() {
    initCharGrab();
    initVideoWin();
    $('watch-url').addEventListener('input', updateWatchPreview);
    $('wd-recent').addEventListener('click', e => { const b = e.target.closest('button[data-id]'); if (b) { $('watch-url').value = 'https://youtu.be/' + b.dataset.id; updateWatchPreview(); startWatch(); } });
    $('seg-talk').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (!b) return; $('sel-talk').value = b.dataset.v; $('sel-talk').dispatchEvent(new Event('change')); segSync(); });
    segSync();
    $('sl-video').addEventListener('input', e => { if (wl) { wl.video.w = clamp(e.target.value / 100, 0.2, 0.98); applyWatchLayout(); } });
    $('sl-video').addEventListener('change', saveWl);
    $('sl-char').addEventListener('input', e => scaleChar(e.target.value / 100));
    $('sel-talk').addEventListener('change', e => { watch.interval = parseInt(e.target.value, 10) || 45; });
    $('watch-url').addEventListener('keydown', e => { if (e.key === 'Enter') startWatch(); });
    window.addEventListener('resize', () => { if (watch.active) applyWatchLayout(); });
    document.addEventListener('pointerdown', e => {
        const pop = $('watch-pop');
        if (pop.style.display === 'block' && !pop.contains(e.target) && !$('gear-btn').contains(e.target)) pop.style.display = 'none';
    });
    // 點到影片後鍵盤會被 YouTube 吃掉，這裡把焦點還給頁面，C／空白鍵／方向鍵才會有效
    window.addEventListener('blur', () => {
        setTimeout(() => {
            const a = document.activeElement;
            if (watch.active && a && a.tagName === 'IFRAME') { a.blur(); window.focus(); }
        }, 0);
    });
    window.addEventListener('keydown', e => {
        if (!watch.active || e.ctrlKey || e.metaKey || e.altKey) return;
        const tg = e.target, tag = (tg && tg.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (tg && tg.isContentEditable)) return;
        if (e.code === 'KeyC') { e.preventDefault(); toggleFocus(); }
        else if (!watch.ready) return;
        else if (e.code === 'Space') { e.preventDefault(); try { watch.ytPlayer.getPlayerState() === 1 ? watch.ytPlayer.pauseVideo() : watch.ytPlayer.playVideo(); } catch (err) {} }
        else if (e.code === 'ArrowLeft') { e.preventDefault(); try { watch.ytPlayer.seekTo(Math.max(0, curT() - 5), true); } catch (err) {} }
        else if (e.code === 'ArrowRight') { e.preventDefault(); try { watch.ytPlayer.seekTo(curT() + 5, true); } catch (err) {} }
    });
}
