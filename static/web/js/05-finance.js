// Amadeus 前端 - 財經快訊面板
// 這些檔案共用同一個全域範圍，載入順序見 templates/web_amadeus.html

// ==========================================
// 財經快訊：面板、她主動提醒
// ==========================================
const fin = { data: null, tab: 'news', seq: null, newsSeq: null };
async function finFetch(path, method, body) {
    const opt = { method: method || 'GET' };
    if (body !== undefined) { opt.headers = {'Content-Type': 'application/json'}; opt.body = JSON.stringify(body); }
    const res = await fetch('/api/finance' + path, opt);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '操作失敗');
    return data;
}
async function finRefresh() { fin.data = await finFetch(''); renderFinance(); }
async function openFinance() {
    try { await finRefresh(); } catch (e) { appendMessage('讀取財經資料失敗：' + escapeHtml(e.message), 'sys-msg'); return; }
    $('fin-dialog').classList.add('open');
}
function closeFinance() { $('fin-dialog').classList.remove('open'); }
function finTime(s) { const d = new Date(s); return isNaN(d) ? '' : (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function finNote(t) { const r = $('fin-result'); if (r) r.textContent = t; }

function renderFinance() {
    const d = fin.data;
    if (!d) return;
    const s = d.settings;
    $('fin-stats').textContent = (s.enabled ? '運作中。' : '尚未啟用。') + '快訊與她說過的財經話只保留 ' + d.ttl_days + ' 天，到期自動刪除。目前存了 ' + d.news.length + ' 則快訊，關注 ' + d.watchlist.length + ' 項。';
    document.querySelectorAll('.fin-tab').forEach(t => t.classList.toggle('on', t.dataset.tab === fin.tab));
    let h = '';
    if (fin.tab === 'news') {
        if (!s.enabled) h += '<div class="mem-empty">還沒有啟用。到「設定」打開後，她會定時看金十快訊，只在總體經濟的重大消息、或和你關注的商品有關時才開口。</div>';
        if (d.alerts.length) h += '<div class="mem-sec">她最近說過的</div>' + d.alerts.slice(0, 5).map(a => '<div class="fin-say">' + escapeHtml(a.zh) + '<div class="mem-meta">' + finTime(a.ts) + '</div></div>').join('');
        if (d.news.length) h += '<div class="mem-sec">她挑出來的快訊（簡體為金十原文）</div>' + d.news.map(n => '<div class="mem-item"><div class="mem-main"><div class="mem-text">' + (n.important ? '<span class="fin-star">★ </span>' : '') + escapeHtml(n.text) + '</div><div class="mem-meta">'
            + finTime(n.ts) + (n.tags.indexOf('macro') >= 0 ? '，總經' : '') + (n.watch.length ? '，關注：' + escapeHtml(n.watch.join('、')) : '') + '</div></div></div>').join('');
        else if (s.enabled) h += '<div class="mem-empty">還沒有符合的快訊。她只會留下「總經重大消息」和「你關注商品」的內容。</div>';
    } else if (fin.tab === 'watch') {
        const have = d.watchlist.map(w => w.name);
        h = '<div class="mem-sec" style="margin-top:0">來自你的自選股（自動，不用自己加）</div>'
          + (d.auto_watch.length ? d.auto_watch.map(w => '<div class="mem-item"><div class="mem-main"><div class="mem-text">' + escapeHtml(w.name) + '</div><div class="mem-meta">會留意：' + escapeHtml(w.keywords.join('、')) + '</div></div></div>').join('')
              : '<div class="mem-empty">看盤的自選股還是空的。到「看盤」加入股票後，這裡會自動出現。</div>')
          + '<div class="mem-sec">額外關注（選填，例如黃金、原油）</div><div class="fin-chips"><div class="fin-chips">' + Object.keys(d.presets).map(k => '<button class="fin-chip" data-act="fin-preset" data-name="' + escapeHtml(k) + '"' + (have.indexOf(k) >= 0 ? ' disabled' : '') + '>' + escapeHtml(k) + '</button>').join('') + '</div>'
          + '<div class="mem-add"><input id="fin-name" placeholder="自己加：名稱，例如 台積電" maxlength="20" autocomplete="off"><input id="fin-kw" placeholder="關鍵字（選填，逗號分隔）" maxlength="120" autocomplete="off"><button class="mem-btn primary" data-act="fin-add">加入</button></div>';
        h += d.watchlist.length ? d.watchlist.map(w => '<div class="mem-item" data-id="' + w.id + '"><div class="mem-main"><div class="mem-text">' + escapeHtml(w.name) + '</div><div class="mem-meta" data-act="fin-kw" title="點一下修改關鍵字" style="cursor:text">關鍵字：' + escapeHtml(w.keywords.join('、')) + '（點一下修改）</div></div><button class="mem-ico" data-act="fin-del" title="移除" aria-label="移除">' + MEM_ICO.del + '</button></div>').join('')
            : '<div class="mem-empty">不加也可以。想多關注自選股以外的東西（像黃金、原油）再加；繁體或簡體都行。</div>';
    } else {
        h = '<label class="mem-set"><input type="checkbox" id="fin-enabled"' + (s.enabled ? ' checked' : '') + '>啟用財經快訊（每分鐘看一次金十）</label>'
          + '<label class="mem-set"><input type="checkbox" id="fin-cards"' + (s.cards ? ' checked' : '') + '>在聊天欄顯示快訊卡片（金十的重點快訊）</label>'
          + '<label class="mem-set"><input type="checkbox" id="fin-mute"' + (s.mute ? ' checked' : '') + '>靜音：只記錄，她不會主動說</label>'
          + '<label class="mem-set"><input type="checkbox" id="fin-voice"' + (s.voice ? ' checked' : '') + '>她說的時候要出聲（取消勾選＝只顯示文字）</label>'
          + '<div class="mem-sec" style="margin-top:0">她多常開口</div><div class="fin-radio">'
          + [['low', '只講重大消息（金十標為重要的總經或關注商品）'], ['normal', '一般（重要總經，加上關注商品的重要或大幅波動）'], ['high', '多一點（凡是總經或關注商品相關都會留意）']].map(r => '<label><input type="radio" name="fin-sens" value="' + r[0] + '"' + (s.sensitivity === r[0] ? ' checked' : '') + '>' + r[1] + '</label>').join('') + '</div>'
          + '<p class="mem-note">最後更新：' + (d.state.last_ok ? finTime(d.state.last_ok) + '（金十回傳 ' + d.state.last_count + ' 則）' : '還沒有成功過') + (d.state.last_error ? '。最近一次錯誤：' + escapeHtml(d.state.last_error) : '') + '</p>'
          + '<div class="mem-row"><button class="mem-btn" data-act="fin-refresh">立即更新</button><button class="mem-btn danger" data-act="fin-clear">清除所有快訊資料</button></div><p class="mem-result" id="fin-result"></p>'
          + '<p class="mem-note">資料來源是金十數據網頁自己使用的快訊介面（沒有官方文件，可能隨時改版或停用），請只作個人、低頻率使用，並留意金十的使用條款。快訊是新聞摘要，不是投資建議，她也不會給買賣建議。她只在總體經濟重大消息、或和你關注的商品有關時才會開口；財經的對話也不會被收進她的長期記憶，' + d.ttl_days + ' 天後連同對話紀錄中的財經內容一起刪除。</p>';
    }
    $('fin-body').innerHTML = h;
}

function finEditKeywords(el) {
    const row = el.closest('.mem-item'), w = fin.data.watchlist.find(x => x.id === row.dataset.id);
    if (!w) return;
    const inp = document.createElement('input');
    inp.className = 'mem-edit'; inp.value = w.keywords.join('、'); inp.maxLength = 200;
    el.replaceWith(inp); inp.focus();
    let done = false;
    const finish = async save => {
        if (done) return; done = true;
        try { if (save && inp.value.trim()) await finFetch('/watch/' + w.id, 'PUT', { keywords: inp.value }); } catch (e) { finNote(e.message); }
        finRefresh();
    };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); });
    inp.addEventListener('blur', () => finish(true));
}

async function finAction(el) {
    const act = el.dataset.act, row = el.closest('.mem-item');
    try {
        if (act === 'fin-kw') { finEditKeywords(el); return; }
        if (act === 'fin-preset') await finFetch('/watch', 'POST', { name: el.dataset.name });
        else if (act === 'fin-add') {
            const n = $('fin-name').value.trim();
            if (!n) { $('fin-name').focus(); return; }
            await finFetch('/watch', 'POST', { name: n, keywords: $('fin-kw').value });
        } else if (act === 'fin-del') await finFetch('/watch/' + row.dataset.id, 'DELETE');
        else if (act === 'fin-refresh') {
            el.disabled = true; finNote('更新中⋯⋯');
            const r = await finFetch('/refresh', 'POST');
            await finRefresh(); finNote('抓取成功：金十回傳 ' + r.fetched + ' 則快訊，其中 ' + r.added + ' 則符合你的條件並存了下來。');
            return;
        } else if (act === 'fin-clear') {
            if (!confirm('確定要清除所有已存的快訊與她說過的財經話嗎？（關注清單和設定會保留）')) return;
            await finFetch('/clear', 'POST');
            await finRefresh(); finNote('已清除。');
            return;
        }
        await finRefresh();
    } catch (e) { finNote(e.message); }
}

function finClock(s) { const d = new Date(s); return isNaN(d) ? '' : String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function finCardHtml(n) {
    const tags = (n.tags.indexOf('macro') >= 0 ? '<span class="nc-tag">總經</span>' : '') + n.watch.map(w => '<span class="nc-tag w">' + escapeHtml(w) + '</span>').join('');
    return '<div class="nc-top"><span class="nc-src">金十快訊</span><time>' + finClock(n.ts) + '</time>' + (n.important ? '<span class="nc-imp">重要</span>' : '') + tags + '</div>'
         + '<div class="nc-text">' + escapeHtml(n.text) + '</div><button class="nc-ask" type="button">問她怎麼看</button>';
}

async function finPoll() {   // 每 10 秒問一次：有沒有新的快訊卡片、她有沒有想主動說的
    if (!document.body.classList.contains('online')) return;
    try {
        const j = await (await fetch('/api/finance/poll?after=' + (fin.seq === null ? -1 : fin.seq) + '&news_after=' + (fin.newsSeq === null ? -1 : fin.newsSeq))).json();
        (j.cards || []).forEach(n => appendMessage(finCardHtml(n), 'news-card' + (n.important ? ' imp' : '')));   // 卡片是無聲的，不看你忙不忙
        fin.newsSeq = (j.cards && j.cards.length) ? Math.max.apply(null, j.cards.map(c => c.seq)) : j.news_last;
        if (fin.seq === null) { fin.seq = j.last; return; }
        const a = j.alerts[0];
        if (!a) return;
        const busy = watch.focus || isProcessingAPI || !player.paused || isRecording || $('user-input').value.trim() !== '';
        if (busy && !a.stale) return;   // 你正在忙（專心模式、講話、打字⋯⋯）就先不打斷，之後再說；等太久就只顯示文字
        fin.seq = a.seq;
        if (!j.cards_on) appendMessage('<span class="mem-tag">金十快訊</span>' + escapeHtml(a.headline), 'mem-msg');
        appendMessage(a.reply, 'ai-msg');
        if (!a.stale && j.voice) playAudioQueue(a.queue);
    } catch (e) {}
}

function initFinanceUI() {
    const body = $('fin-body');
    body.addEventListener('click', e => { const el = e.target.closest('[data-act]'); if (el && !el.disabled) finAction(el); });
    body.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.target.id === 'fin-name' || e.target.id === 'fin-kw')) { const b = body.querySelector('[data-act="fin-add"]'); if (b) b.click(); } });
    body.addEventListener('change', async e => {
        const t = e.target;
        try {
            if (t.id === 'fin-enabled') await finFetch('/settings', 'POST', { enabled: t.checked });
            else if (t.id === 'fin-mute') await finFetch('/settings', 'POST', { mute: t.checked });
            else if (t.id === 'fin-cards') await finFetch('/settings', 'POST', { cards: t.checked });
            else if (t.id === 'fin-voice') await finFetch('/settings', 'POST', { voice: t.checked });
            else if (t.name === 'fin-sens') await finFetch('/settings', 'POST', { sensitivity: t.value });
            else return;
            await finRefresh();
        } catch (err) { finNote(err.message); }
    });
    document.querySelector('.fin-tabs').addEventListener('click', e => { const t = e.target.closest('.fin-tab'); if (t) { fin.tab = t.dataset.tab; renderFinance(); } });
    $('fin-dialog').addEventListener('pointerdown', e => { if (e.target === $('fin-dialog')) closeFinance(); });
    window.addEventListener('keydown', e => { if (e.key === 'Escape' && $('fin-dialog').classList.contains('open')) closeFinance(); });
    $('chat-box').addEventListener('click', e => {      // 快訊卡片上的「問她怎麼看」
        const b = e.target.closest('.nc-ask');
        if (!b) return;
        const t = b.closest('.news-card').querySelector('.nc-text').textContent.slice(0, 140);
        $('user-input').value = '這則快訊你怎麼看？「' + t + '」';
        sendMessage();
    });
    setInterval(finPoll, 10000);
}

function initSystem() {
    player.src = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
    player.play().then(() => {
        const ss = document.getElementById('start-screen'); ss.classList.add('hide'); setTimeout(() => { ss.style.display = 'none'; }, 700);
        document.body.classList.add('online'); relayout();
        appendMessage('已連線。輸入文字、按麥克風說話，或直接點擊她。', 'sys-msg');
        setTimeout(greetOnConnect, 900);
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        analyser = audioCtx.createAnalyser(); sourceNode = audioCtx.createMediaElementSource(player);
        sourceNode.connect(analyser); analyser.connect(audioCtx.destination); analyser.fftSize = 256;
        dataArray = new Uint8Array(analyser.frequencyBinCount); requestAnimationFrame(lipSyncLoop);

        // ==========================================
        // 【修正】點擊 CONNECT 後，強制請求陀螺儀權限
        // ==========================================
        if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
            // iOS 13+ 裝置會跳出權限詢問
            DeviceOrientationEvent.requestPermission()
                .then(permissionState => {
                    if (permissionState === 'granted') {
                        window.addEventListener('deviceorientation', handleOrientation);
                    } else {
                        alert("陀螺儀權限被拒絕，無法使用 3D 透視功能。");
                    }
                })
                .catch(console.error);
        } else {
            // Android 或不支援權限請求的裝置直接監聽
            window.addEventListener('deviceorientation', handleOrientation);
        }

    }).catch(e => console.log("解鎖失敗:", e));
}

function lipSyncLoop() {
    if (currentModel) {
        // 1. 語音嘴唇連動
        if (!player.paused) {
            analyser.getByteFrequencyData(dataArray);
            let sum = 0; for(let i = 0; i < dataArray.length; i++) sum += dataArray[i];
            currentModel.internalModel.coreModel.setParamFloat("PARAM_MOUTH_OPEN_Y", Math.min(1.0, (sum / dataArray.length) / 50.0));
        } else {
            currentModel.internalModel.coreModel.setParamFloat("PARAM_MOUTH_OPEN_Y", 0);
        }

        // 2. 陀螺儀平滑插值與物理參數設置 (頭部與身體一起動，效果最大化)
        currentGyroX += (targetGyroX - currentGyroX) * 0.1;
        currentGyroY += (targetGyroY - currentGyroY) * 0.1;
        
        // 強制覆蓋 X/Y/Z 轉向參數
        currentModel.internalModel.coreModel.setParamFloat("PARAM_ANGLE_X", currentGyroX);
        currentModel.internalModel.coreModel.setParamFloat("PARAM_ANGLE_Y", currentGyroY);
        currentModel.internalModel.coreModel.setParamFloat("PARAM_ANGLE_Z", -currentGyroX * 0.5); 
        currentModel.internalModel.coreModel.setParamFloat("PARAM_BODY_ANGLE_X", currentGyroX);
        currentModel.internalModel.coreModel.setParamFloat("PARAM_BODY_ANGLE_Y", currentGyroY);
    }
    requestAnimationFrame(lipSyncLoop);
}

async function sendMessage(autoBase64 = null, autoText = null) {
    const input = document.getElementById('user-input');
    let text = autoText || input.value.trim();
    const snapshotBase64 = autoBase64 || (videoStream ? captureFrame() : null);
    if (!text && !snapshotBase64) return;
    if (!text && snapshotBase64) text = "妳看看畫面裡有什麼。";

    let displayUserMsg = escapeHtml(text);
    if (snapshotBase64) displayUserMsg += `<img class="snap" src="${snapshotBase64}" alt="">`;
    appendMessage(displayUserMsg, 'user-msg');

    const payload = { text: text };
    if (autoText) payload.auto = true;
    if (snapshotBase64) payload.image = snapshotBase64;
    if (watch.active) payload.watch = { t: curT() };
    if (stock.open) payload.stock = ($('stock-win').dataset.v === 'chart' && ck.sym) ? Object.assign({ sym: ck.sym }, ckChartCtx()) : true;
    input.value = '';

    isProcessingAPI = true; setState('thinking'); showTyping();
    try {
        const res = await fetch('/api/chat', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload) });
        const data = await res.json();
        hideTyping();
        if (data.error) { appendMessage('系統錯誤: ' + escapeHtml(data.error), 'sys-msg'); setState('idle'); return; }
        appendMessage(data.reply, 'ai-msg');
        playAudioQueue(data.queue);
    } catch (err) {
        hideTyping();
        appendMessage('連線失敗，請確認伺服器仍在執行。', 'sys-msg');
        setState('idle');
    } finally {
        isProcessingAPI = false;
    }
}

function appendMessage(htmlContent, className) {
    const box = document.getElementById('chat-box');
    box.insertAdjacentHTML('beforeend', `<div class="msg ${className}">${htmlContent}</div>`);
    box.scrollTop = box.scrollHeight;
}

async function playAudioQueue(queue) {
    currentAudioSessionId++;
    let sessionId = currentAudioSessionId;
    setState('speaking'); duckVideo(true);
    for (let block of queue) {
        if (sessionId !== currentAudioSessionId) return;
        applyExpression(block.expression);
        for (let sentence of block.sentences) {
            if (sessionId !== currentAudioSessionId) return;
            player.src = '/api/tts?text=' + encodeURIComponent(sentence) + '&expr=' + encodeURIComponent(block.expression || 'f01');
            await new Promise(resolve => {
                player.onended = resolve; player.onerror = resolve; player.play().catch(e => resolve());
            });
        }
    }
    if (sessionId === currentAudioSessionId) { setState('idle'); duckVideo(false); scheduleExpressionReset(); }
}
