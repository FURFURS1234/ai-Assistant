// Amadeus 前端 - 一起看盤：面板、報價、分頁
// 這些檔案共用同一個全域範圍，載入順序見 templates/web_amadeus.html

// ==========================================
// 一起看盤：報價由 stock_feed.py 送到後端，這裡每 1.5 秒取一次。面板開著時，她才會對盤面插話。
// ==========================================
const SK_KEY = 'amadeusStock';
const stock = { open: false, timer: null, alertSince: null, busy: false, lastSpeak: 0, lastPx: {}, polling: false, wl: [], pa: [], quotes: {} };
function skLoadPrefs() { try { return JSON.parse(localStorage.getItem(SK_KEY) || '{}'); } catch (e) { return {}; } }
function skSavePrefs(patch) { try { localStorage.setItem(SK_KEY, JSON.stringify(Object.assign(skLoadPrefs(), patch))); } catch (e) {} }
function skFmt(x) { return x == null ? '—' : (+x).toLocaleString('en-US', { maximumFractionDigits: 2 }); }
function skSetStatus(s, text) { const el = $('sk-status'); el.dataset.s = s; el.querySelector('span').textContent = text; }

function skPlace() {
    const w = $('stock-win'), W = window.innerWidth, H = window.innerHeight, r = w.getBoundingClientRect();
    const p = skLoadPrefs().pos;
    let x, y;
    if (p) { x = p.x * W; y = p.y * H; }
    else if (DESKTOP_MQ.matches) { x = 16; y = 170; }
    else { x = (W - r.width) / 2; y = $('brand').getBoundingClientRect().bottom + 8; }
    w.style.left = clamp(x, 4, Math.max(4, W - r.width - 4)) + 'px';
    w.style.top = clamp(y, 4, Math.max(4, H - r.height - 4)) + 'px';
}

function skInitDrag() {
    const bar = $('sk-bar'), w = $('stock-win');
    let on = false, sx = 0, sy = 0, ox = 0, oy = 0;
    bar.addEventListener('pointerdown', e => {
        if (e.target.closest('button')) return;
        on = true; sx = e.clientX; sy = e.clientY;
        const r = w.getBoundingClientRect(); ox = r.left; oy = r.top;
        bar.setPointerCapture(e.pointerId); document.body.classList.add('dragging');
    });
    bar.addEventListener('pointermove', e => {
        if (!on) return;
        const r = w.getBoundingClientRect();
        w.style.left = clamp(ox + e.clientX - sx, 4, Math.max(4, window.innerWidth - r.width - 4)) + 'px';
        w.style.top = clamp(oy + e.clientY - sy, 4, Math.max(4, window.innerHeight - 60)) + 'px';
    });
    const end = () => {
        if (!on) return;
        on = false; document.body.classList.remove('dragging');
        const r = w.getBoundingClientRect();
        skSavePrefs({ pos: { x: r.left / window.innerWidth, y: r.top / window.innerHeight } });
    };
    bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
}

function skSpark(pts) {
    if (!pts || pts.length < 2) return '<span></span>';
    const lo = Math.min.apply(null, pts), hi = Math.max.apply(null, pts), rng = hi - lo;
    const line = pts.map((v, i) => (i * 70 / (pts.length - 1)).toFixed(1) + ',' + (rng ? 25 - (v - lo) / rng * 22 : 14).toFixed(1)).join(' ');
    return '<svg class="sp" viewBox="0 0 70 28" aria-hidden="true"><polygon class="ar" points="0,28 ' + line + ' 70,28"/><polyline points="' + line + '"/></svg>';
}

function skChg(q) {
    if (q.change == null) return '';
    const arrow = q.change > 0 ? '▲ ' : q.change < 0 ? '▼ ' : '– ';
    return arrow + skFmt(Math.abs(q.change)) + '　' + Math.abs(q.pct || 0).toFixed(2) + '%';
}

function skRow(sym, q, dim) {
    const s = escapeHtml(sym), rm = '<button class="rm" data-rm="' + s + '" title="移除" aria-label="移除 ' + s + '">×</button>';
    if (!q) return '<div class="sk-row noquote flat" data-sym="' + s + '"><div class="nm"><b>' + s + '</b><small>尚未收到報價</small></div><span></span><div class="px"><b>—</b></div>' + rm + '</div>';
    const dir = q.change > 0 ? 'up' : q.change < 0 ? 'dn' : 'flat';
    const prev = stock.lastPx[sym];
    stock.lastPx[sym] = q.price;
    const fl = prev != null && q.price !== prev ? (q.price > prev ? ' tk-up' : ' tk-dn') : '';
    const sub = escapeHtml(q.name || '') + (q.volume ? '　' + skFmt(q.volume) + ' 張' : '');
    return '<div class="sk-row ' + dir + (dim && q.age > dim ? ' stale' : '') + '" data-sym="' + s + '">'
         + '<div class="nm"><b>' + s + '</b><small>' + sub + '</small></div>' + skSpark(q.spark)
         + '<div class="px"><b class="' + fl.trim() + '">' + skFmt(q.price) + '</b><small>' + skChg(q) + '</small></div>' + rm + '</div>';
}

function ckHead() {      // K 線圖上方的大字現價
    const el = $('ck-px');
    if (!el) return;
    const q = ck.sym && stock.quotes[ck.sym];
    const html = q ? '<b class="' + (q.change > 0 ? 'up' : q.change < 0 ? 'dn' : '') + '">' + skFmt(q.price) + '</b><span class="chip ' + (q.change > 0 ? 'up' : q.change < 0 ? 'dn' : '') + '">' + skChg(q) + '</span>' : '';
    if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; }
}

function skcomRender(sk) {
    if (!sk) return;
    const msg = $('sk-login-msg'), btn = $('sk-login-btn'), uid = $('sk-uid'), pwd = $('sk-pwd');
    $('sk-login').classList.toggle('connected', !!sk.connected);
    if (sk.connected) {
        uid.style.display = 'none'; pwd.style.display = 'none';
        btn.textContent = '中斷連線'; btn.disabled = false;
        msg.textContent = sk.status || '已連線群益';
        msg.className = 'sk-login-msg ok';
    } else {
        uid.style.display = ''; pwd.style.display = '';
        btn.textContent = sk.connecting ? '連線中...' : '登入報價';
        btn.disabled = !!sk.connecting;
        msg.textContent = sk.error || sk.status || '尚未登入群益（支援台股與期貨 TM00、UNF00）';
        msg.className = 'sk-login-msg' + (sk.error ? ' err' : '');
    }
}

async function skcomToggleLogin() {
    const btn = $('sk-login-btn'), msg = $('sk-login-msg');
    if (btn.textContent === '中斷連線') {
        btn.disabled = true;
        try {
            const r = await (await fetch('/api/stock/skcom/logout', { method: 'POST' })).json();
            skcomRender(r.skcom);
        } catch (e) { msg.textContent = '中斷失敗'; msg.className = 'sk-login-msg err'; }
        btn.disabled = false;
        return;
    }
    const uid = $('sk-uid').value.trim(), pwd = $('sk-pwd').value;
    if (!uid || !pwd) { msg.textContent = '請輸入群益帳號與密碼'; msg.className = 'sk-login-msg err'; return; }
    btn.disabled = true; btn.textContent = '連線中...';
    msg.textContent = '正在登入群益行情主機...'; msg.className = 'sk-login-msg';
    try {
        const res = await fetch('/api/stock/skcom/login', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ uid: uid, pwd: pwd })
        });
        const d = await res.json();
        if (d.error) { msg.textContent = d.error; msg.className = 'sk-login-msg err'; }
        else { $('sk-pwd').value = ''; }
        if (d.skcom) skcomRender(d.skcom);
        skPoll();
    } catch (e) {
        msg.textContent = '連線失敗，請確認伺服器仍在執行'; msg.className = 'sk-login-msg err';
    } finally {
        btn.disabled = false;
    }
}

function renderStock(d) {
    stock.wl = d.watchlist; stock.pa = d.price_alerts || []; stock.quotes = d.quotes;
    paRender(); ckSyncSymbols(); skcomRender(d.skcom);
    if (!stock.open) return;                       // 面板關著時只維持資料與到價通知，不畫畫面
    const dim = d.market === '盤中' ? d.feed.stale_after : 0;
    $('sk-list').innerHTML = d.watchlist.length
        ? d.watchlist.map(sym => skRow(sym, d.quotes[sym], dim)).join('')
        : '<div class="sk-empty">自選股是空的，在上面輸入股票代號加入。</div>';
    const age = d.feed.age;
    if (age === null) skSetStatus('off', d.market + '・尚未收到報價');
    else if (age <= d.feed.stale_after) skSetStatus('live', d.market + '・即時' + (d.feed.source ? '（' + d.feed.source + '）' : ''));
    else if (d.market === '盤中') skSetStatus('stale', '報價中斷 ' + Math.round(age) + ' 秒');
    else skSetStatus('off', d.market);
    const times = Object.keys(d.quotes).map(k => d.quotes[k].time).filter(Boolean).sort();
    $('sk-time').textContent = times.length ? times[times.length - 1] : '';
    const nUp = d.watchlist.filter(s => d.quotes[s] && d.quotes[s].change > 0).length, nDn = d.watchlist.filter(s => d.quotes[s] && d.quotes[s].change < 0).length;
    $('sk-strip').innerHTML = '<span class="st">' + escapeHtml(d.market) + '</span><span class="chip up">▲ ' + nUp + '</span><span class="chip dn">▼ ' + nDn + '</span>';
    ckHead();
}

async function skPoll() {
    if (stock.polling) return;
    stock.polling = true;
    try {
        const res = await fetch('/api/stock/quotes' + (stock.alertSince === null ? '' : '?alert_since=' + stock.alertSince), { cache: 'no-store' });
        const d = await res.json();
        renderStock(d);
        if (stock.alertSince === null || d.alert_seq < stock.alertSince) { stock.alertSince = d.alert_seq; return; }   // 第一次只對齊，不重播舊的提醒
        if (d.alerts.length) {
            stock.alertSince = d.alert_seq;
            const hits = d.alerts.filter(a => a.kind === 'price'), others = d.alerts.filter(a => a.kind !== 'price');
            if (hits.length) callIncoming(hits);                       // 到價：不管面板開不開都會響
            if (others.length) skMaybeReact(others[others.length - 1]); // 一般波動：只在面板開著時由她插話
        }
    } catch (e) {
        skSetStatus('off', '連不上伺服器');
    } finally {
        stock.polling = false;
    }
}

function skMaybeReact(a) {
    if (!stock.open || !$('sk-auto').checked || stock.busy || isProcessingAPI || isRecording || !player.paused || watch.focus) return;
    if (!document.body.classList.contains('online')) return;
    if (Date.now() - stock.lastSpeak < (parseInt($('sk-talk').value, 10) || 120) * 1000) return;
    skReact({ mode: 'alert', alert_id: a.id }, false);
}

async function skReact(payload, loud) {
    if (stock.busy) return;
    stock.busy = true;
    if (loud) { setState('thinking'); showTyping(); }
    try {
        const res = await fetch('/api/stock/react', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload) });
        const data = await res.json();
        if (loud) hideTyping();
        if (data.error) { if (loud) { appendMessage('系統錯誤: ' + escapeHtml(data.error), 'sys-msg'); setState('idle'); } return; }
        if (data.skip) { if (loud) setState('idle'); return; }
        if (!loud && (isProcessingAPI || isRecording || !player.paused)) return;   // 等待期間情況變了就不說了
        stock.lastSpeak = Date.now();
        appendMessage(data.reply, 'ai-msg');
        playAudioQueue(data.queue);
    } catch (err) {
        if (loud) { hideTyping(); setState('idle'); appendMessage('連線失敗，請確認伺服器仍在執行。', 'sys-msg'); }
    } finally {
        stock.busy = false;
    }
}

function stockAsk(sym) {
    const p = { mode: 'ask', symbol: sym || '' };
    if ($('stock-win').dataset.v === 'chart' && ck.sym) { p.symbol = ck.sym; p.chart = ckChartCtx(); }   // 正在看圖：連 K 線、均線、水平線一起給她
    skReact(p, true);
}

async function skWatchlist(body) {
    try {
        const res = await fetch('/api/stock/watchlist', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body) });
        const d = await res.json();
        if (d.error) { appendMessage(escapeHtml(d.error), 'sys-msg'); return false; }
        skPoll();
        return true;
    } catch (e) { appendMessage('連線失敗，請確認伺服器仍在執行。', 'sys-msg'); return false; }
}
async function stockAdd() {
    const inp = $('sk-code'), code = inp.value.trim().toUpperCase();
    if (code && await skWatchlist({ add: code })) inp.value = '';
}
function stockRemove(sym) { skWatchlist({ remove: sym }); }

function skSetTimer(ms) { clearInterval(stock.timer); stock.timer = setInterval(skPoll, ms); }
function openStockPanel() {
    stock.open = true;
    document.body.classList.add('stock-on'); $('stock-btn').classList.add('on');
    skApplySize(); skPlace(); skPoll(); skSetTimer(1500);
    if ($('stock-win').dataset.v === 'chart') ckEnter();
}
function closeStockPanel() {
    stock.open = false;
    document.body.classList.remove('stock-on'); $('stock-btn').classList.remove('on');
    skSetTimer(4000);                                // 關掉面板後仍低頻輪詢，到價通知才不會漏
    ckLeave();
}
function toggleStockPanel() { stock.open ? closeStockPanel() : openStockPanel(); }

function initStockUI() {
    const p = skLoadPrefs(), sel = $('sk-talk');
    if (typeof p.auto === 'boolean') $('sk-auto').checked = p.auto;
    if (p.talk && Array.from(sel.options).some(o => o.value === String(p.talk))) sel.value = String(p.talk);
    $('sk-auto').addEventListener('change', e => skSavePrefs({ auto: e.target.checked }));
    sel.addEventListener('change', e => skSavePrefs({ talk: e.target.value }));
    $('sk-code').addEventListener('keydown', e => { if (e.key === 'Enter') stockAdd(); });
    $('sk-pwd').addEventListener('keydown', e => { if (e.key === 'Enter') skcomToggleLogin(); });
    $('sk-list').addEventListener('click', e => {
        const rm = e.target.closest('[data-rm]');
        if (rm) { stockRemove(rm.dataset.rm); return; }
        const row = e.target.closest('[data-sym]');
        if (row) { skView('chart'); ckSetSym(row.dataset.sym); }   // 點自選股那一列＝用 K 線圖看這檔
    });
    skInitDrag();
    initChartUI();
    initAlertUI();
    skSetTimer(4000);
    window.addEventListener('resize', () => { if (stock.open) { skApplySize(); skPlace(); } });
}
// ==========================================
// 分頁、視窗大小
// ==========================================
function skApplySize() {
    const w = $('stock-win'), s = ck.cfg && ck.cfg.size;
    if (s) {
        w.style.setProperty('--skw', Math.min(s.w, window.innerWidth - 8) + 'px');
        w.style.setProperty('--skh', Math.min(s.h, window.innerHeight - 8) + 'px');
    }
}
function skView(v) {
    $('stock-win').dataset.v = v;
    ['list', 'chart', 'alert'].forEach(k => $('sk-tab-' + k).classList.toggle('on', k === v));
    if (v === 'chart') ckEnter(); else ckLeave();
    skApplySize(); skPlace();
}
function skInitGrip() {
    const grip = $('sk-grip'), win = $('stock-win');
    let on = false, sx = 0, sy = 0, sw = 0, sh = 0;
    grip.addEventListener('pointerdown', e => {
        on = true; const r = win.getBoundingClientRect();
        sx = e.clientX; sy = e.clientY; sw = r.width; sh = r.height;
        grip.setPointerCapture(e.pointerId); document.body.classList.add('dragging'); e.preventDefault();
    });
    grip.addEventListener('pointermove', e => {
        if (!on) return;
        const r = win.getBoundingClientRect();
        const w = clamp(sw + e.clientX - sx, 340, Math.max(340, window.innerWidth - r.left - 4));
        const h = clamp(sh + e.clientY - sy, 300, Math.max(300, window.innerHeight - r.top - 4));
        ck.cfg.size = { w: Math.round(w), h: Math.round(h) };
        win.style.setProperty('--skw', w + 'px'); win.style.setProperty('--skh', h + 'px');
    });
    const end = () => { if (!on) return; on = false; document.body.classList.remove('dragging'); ckSave(); };
    grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
}
