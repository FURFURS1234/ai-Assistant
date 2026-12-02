// Amadeus 前端 - 到價通知（電話來電鈴聲）
// 這些檔案共用同一個全域範圍，載入順序見 templates/web_amadeus.html

// ==========================================
// 到價通知：後端偵測，響的時候用「電話來電」的鈴聲通知；接聽後她會開口說。
// ==========================================
function paHas(sym, px) { return stock.pa.some(a => a.symbol === sym && a.price === px); }
async function paPost(body) {
    try {
        const res = await fetch('/api/stock/price_alerts', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body) });
        const d = await res.json();
        if (d.error) { appendMessage(escapeHtml(d.error), 'sys-msg'); return false; }
        setTimeout(skPoll, 150);
        return true;
    } catch (e) { appendMessage('連線失敗，請確認伺服器仍在執行。', 'sys-msg'); return false; }
}
async function paArm(sym, px) {
    if ('Notification' in window && Notification.permission === 'default') { try { Notification.requestPermission(); } catch (e) {} }   // 分頁在背景時，用系統通知提醒
    return paPost({ add: { symbol: sym, price: px } });
}
async function paAdd() {
    const sym = $('pa-sym').value, px = parseFloat($('pa-px').value);
    if (!sym) { appendMessage('請先在「自選股」加入標的', 'sys-msg'); return; }
    if (!(px > 0)) { appendMessage('請輸入正確的價格', 'sys-msg'); return; }
    if (await paArm(sym, px)) $('pa-px').value = '';
}
function paRender() {
    $('sk-alert-n').textContent = stock.pa.length ? String(stock.pa.length) : '';
    const html = stock.pa.length ? stock.pa.map(a => {
        const q = stock.quotes[a.symbol], dir = a.dir === 'down' ? 'dn' : 'up';
        const dist = q && q.price ? (a.price - q.price) / q.price * 100 : null;
        return '<div class="pa-row ' + dir + '"><span class="pa-ic">' + (dir === 'dn' ? '▼' : '▲') + '</span><div class="pa-main"><b>' + escapeHtml(a.symbol) + '</b><small>' + escapeHtml(a.name || '') + '</small>'
            + '<div class="pa-sub">' + (a.dir === 'up' ? '漲到 ≥ ' : a.dir === 'down' ? '跌到 ≤ ' : '到價 ') + '<em>' + skFmt(a.price) + '</em>' + (q ? '　現價 ' + skFmt(q.price) : '')
            + (dist != null ? '　距離 ' + (dist > 0 ? '+' : '') + dist.toFixed(2) + '%' : '') + '</div></div><button data-id="' + a.id + '" aria-label="刪除">×</button></div>';
    }).join('') : '<div class="sk-empty big"><svg viewBox="0 0 24 24"><path d="M6 17h12l-1.6-2.2V10a4.4 4.4 0 0 0-8.8 0v4.8z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg><b>還沒有到價通知</b><span>上面選標的、輸入價格就能新增；也可以在 K 線圖的水平線上點鈴鐺。</span></div>';
    const el = $('pa-list');
    if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; }
    if (!$('ck-pop-lines').hidden) ckRenderLines();
}

const ring = { ctx: null, timer: null, stopT: null, master: null };
const call = { items: [], alert: null };
function ringCtx() {
    if (!ring.ctx) { try { ring.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; } }
    if (ring.ctx.state === 'suspended') ring.ctx.resume().catch(() => {});
    return ring.ctx;
}
function ringBurst(ctx, dest, t0, dur) {      // 440Hz + 480Hz，再用 20Hz 調幅，就是老式電話的「嘟嘟嘟」鈴聲
    const out = ctx.createGain(), am = ctx.createGain(), lfo = ctx.createOscillator(), depth = ctx.createGain();
    out.gain.setValueAtTime(0, t0); out.gain.linearRampToValueAtTime(0.2, t0 + 0.02);
    out.gain.setValueAtTime(0.2, t0 + dur - 0.03); out.gain.linearRampToValueAtTime(0, t0 + dur);
    am.gain.value = 0.5; lfo.frequency.value = 20; depth.gain.value = 0.5;
    lfo.connect(depth); depth.connect(am.gain);
    [440, 480].forEach(f => { const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f; o.connect(am); o.start(t0); o.stop(t0 + dur + 0.05); });
    am.connect(out); out.connect(dest);
    lfo.start(t0); lfo.stop(t0 + dur + 0.05);
}
function ringCycle() {
    const ctx = ringCtx();
    if (ctx && ring.master) { const t = ctx.currentTime + 0.05; ringBurst(ctx, ring.master, t, 0.42); ringBurst(ctx, ring.master, t + 0.62, 0.42); }
    try { if (navigator.vibrate) navigator.vibrate([420, 200, 420]); } catch (e) {}
}
function ringStop() {
    clearInterval(ring.timer); clearTimeout(ring.stopT); ring.timer = ring.stopT = null;
    if (ring.master && ring.ctx) {
        const m = ring.master; ring.master = null;
        try { m.gain.setTargetAtTime(0, ring.ctx.currentTime, 0.02); } catch (e) {}
        setTimeout(() => { try { m.disconnect(); } catch (e) {} }, 250);
    }
    try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) {}
}
function ringStart() {
    ringStop();
    const ctx = ringCtx();
    if (!ctx) return;
    ring.master = ctx.createGain(); ring.master.connect(ctx.destination);
    ringCycle(); ring.timer = setInterval(ringCycle, 2600);
    ring.stopT = setTimeout(() => {                       // 響 30 秒沒接就停，卡片留著當未接來電
        ringStop(); $('call-card').classList.remove('ringing'); $('call-title').textContent = '未接來電・到價通知';
    }, 30000);
}
function callIncoming(alerts) {
    alerts.forEach(a => call.items.push(a));
    call.items = call.items.slice(-3); call.alert = call.items[call.items.length - 1];
    $('call-title').textContent = '到價通知';
    $('call-sub').textContent = call.items.map(a => a.text).join('\n');
    const card = $('call-card'); card.hidden = false; card.classList.add('ringing');
    if ($('pa-sound').checked) ringStart();
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
        try { new Notification('到價通知', { body: call.alert.text, tag: 'amadeus-price' }); } catch (e) {}
    }
}
function callClose() { ringStop(); $('call-card').hidden = true; $('call-card').classList.remove('ringing'); call.items = []; call.alert = null; }
function callHangup() { callClose(); }
function callAnswer() { const a = call.alert; callClose(); if (a && a.id > 0) skReact({ mode: 'alert', alert_id: a.id }, true); }
function ringTest() { callIncoming([{ id: -1, text: '試鈴聲：2330 台積電 到價 1,000（現價 1,001）' }]); }

function initAlertUI() {
    const p = skLoadPrefs();
    if (typeof p.ring === 'boolean') $('pa-sound').checked = p.ring;
    $('pa-sound').addEventListener('change', e => skSavePrefs({ ring: e.target.checked }));
    $('pa-px').addEventListener('keydown', e => { if (e.key === 'Enter') paAdd(); });
    $('pa-list').addEventListener('click', e => { const b = e.target.closest('[data-id]'); if (b) paPost({ remove: +b.dataset.id }); });
    const unlock = () => ringCtx();                       // 瀏覽器要求聲音要在使用者操作後才能開始
    document.addEventListener('pointerdown', unlock, { once: true });
    document.addEventListener('keydown', unlock, { once: true });
    skPoll();
}

window.onload = function() { initStockUI(); loadLive2D(); initWatchUI(); initMusicUI(); initMemoryUI(); initFinanceUI(); };
