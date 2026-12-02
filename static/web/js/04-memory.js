// Amadeus 前端 - 記憶面板
// 這些檔案共用同一個全域範圍，載入順序見 templates/web_amadeus.html

// ==========================================
// 記憶：面板、「她記住了…」提示、連線打招呼
// ==========================================
const mem = { data: null, tab: 'facts', lastEvent: null };
const MEM_ICO = {
    pin: '<svg viewBox="0 0 24 24"><path d="M12 17v5M8 3h8l-1 6 3 3v2H6v-2l3-3z"/></svg>',
    del: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg>',
    ok: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7"/></svg>'
};
function fmtDate(s) { const d = new Date(s); return isNaN(d) ? '' : (d.getMonth() + 1) + '/' + d.getDate(); }

async function memFetch(path, method, body) {
    const opt = { method: method || 'GET' };
    if (body !== undefined) { opt.headers = {'Content-Type': 'application/json'}; opt.body = JSON.stringify(body); }
    const res = await fetch('/api/memory' + path, opt);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '操作失敗');
    return data;
}
async function memRefresh() { mem.data = await memFetch(''); renderMemory(); }
async function openMemory() {
    try { await memRefresh(); } catch (e) { appendMessage('讀取記憶失敗：' + escapeHtml(e.message), 'sys-msg'); return; }
    $('memory-dialog').classList.add('open');
}
function closeMemory() { $('memory-dialog').classList.remove('open'); }

function memItem(kind, id, text, meta, opts) {
    opts = opts || {};
    return '<div class="mem-item' + (opts.done ? ' done' : '') + '" data-kind="' + kind + '" data-id="' + id + '" data-flag="' + (opts.flag ? '1' : '0') + '">'
        + (opts.left || '')
        + '<div class="mem-main"><div class="mem-text" data-act="edit">' + escapeHtml(text) + '</div><div class="mem-meta">' + escapeHtml(meta) + '</div></div>'
        + '<button class="mem-ico" data-act="del" title="刪除" aria-label="刪除">' + MEM_ICO.del + '</button></div>';
}
function memAddRow(kind, hint) {
    return '<div class="mem-add"><input id="mem-new" placeholder="' + hint + '" maxlength="160" autocomplete="off"><button class="mem-btn primary" data-act="add" data-kind="' + kind + '">加入</button></div>';
}

function renderMemory() {
    const d = mem.data;
    if (!d) return;
    const m = d.meta;
    $('mem-stats').textContent = (m.enabled ? '' : '（記憶已關閉）') + '認識第 ' + m.days_together + ' 天，聊過 ' + m.chat_count + ' 則訊息，關於你的事 '
        + d.facts.length + ' 條，回憶 ' + d.episodes.length + ' 則' + (d.unprocessed ? '，有 ' + d.unprocessed + ' 則對話等待整理' : '') + '。';
    document.querySelectorAll('.mem-tab').forEach(t => t.classList.toggle('on', t.dataset.tab === mem.tab));
    let h = '';
    if (mem.tab === 'facts') {
        h = memAddRow('facts', '手動加入一件她該記住的事，例如：岡部喜歡無糖綠茶');
        h += d.facts.length ? d.facts.map(f => memItem('facts', f.id, f.text,
            (f.source === 'manual' ? '手動加入' : f.source === 'import' ? '匯入' : '她自己記下') + '，' + fmtDate(f.updated),
            { flag: f.pinned, left: '<button class="mem-ico' + (f.pinned ? ' on' : '') + '" data-act="pin" title="釘選：每次對話都一定會帶入" aria-label="釘選">' + MEM_ICO.pin + '</button>' })).join('')
            : '<div class="mem-empty">還沒有記憶。聊天時她會自動記下重要的事，你也可以在這裡手動加入。<br>點文字可以修改，垃圾桶是「叫她忘記」。</div>';
    } else if (mem.tab === 'episodes') {
        h = d.episodes.length ? d.episodes.map(e => memItem('episodes', e.id, e.summary, fmtDate(e.ts) + (e.mood ? '，' + e.mood : '') + (e.archived ? '，已濃縮進月摘要' : ''))).join('')
            : '<div class="mem-empty">還沒有回憶。聊過一陣子之後，她會把每次見面發生的事像日記一樣記下來。</div>';
        if (d.summaries.length) h += '<div class="mem-sec">更早之前（月摘要）</div>' + d.summaries.map(s => memItem('summaries', s.id, s.text, s.period)).join('');
    } else if (mem.tab === 'followups') {
        h = memAddRow('followups', '手動加入一件她之後可以問你的事');
        h += d.followups.length ? d.followups.map(q => memItem('followups', q.id, q.text, (q.done ? '已問過或不需要了，' : '還沒問，') + fmtDate(q.created),
            { done: q.done, flag: q.done, left: '<button class="mem-ico' + (q.done ? ' on' : '') + '" data-act="done" title="標記為已完成" aria-label="標記為已完成">' + MEM_ICO.ok + '</button>' })).join('')
            : '<div class="mem-empty">她出於好奇想之後再問你的事，會出現在這裡，然後在合適的時機自然地問你。</div>';
    } else {
        h = '<label class="mem-set"><input type="checkbox" id="mem-enabled"' + (m.enabled ? ' checked' : '') + '>啟用記憶</label>'
          + '<p class="mem-note">記憶存在你電腦的這個資料夾：' + escapeHtml(d.dir) + '。為了讓她記得，記憶內容會隨對話一起傳給 Gemini（Google）。關閉後，新的對話不會再被記錄，她也不會帶入舊記憶。</p>'
          + '<div class="mem-row"><button class="mem-btn" data-act="flush">立即整理記憶</button><a class="mem-btn" href="/api/memory/export" download>匯出</a>'
          + '<button class="mem-btn" data-act="import">匯入（合併）</button><input type="file" id="mem-file" accept="application/json,.json" hidden></div>'
          + '<p class="mem-result" id="mem-result"></p>'
          + '<div class="mem-danger"><p>全部忘記會刪除所有記憶、對話紀錄和備份，無法復原。要繼續請在下面輸入「忘記」。</p>'
          + '<div class="mem-row"><input class="mem-edit" id="mem-confirm" placeholder="輸入：忘記" style="max-width:160px" autocomplete="off"><button class="mem-btn danger" id="mem-reset" data-act="reset" disabled>全部忘記</button></div></div>';
    }
    $('mem-body').innerHTML = h;
}

function memEdit(el, row) {
    const kind = row.dataset.kind, old = el.textContent;
    const inp = document.createElement('input');
    inp.className = 'mem-edit'; inp.value = old; inp.maxLength = kind === 'episodes' || kind === 'summaries' ? 400 : 160;
    el.replaceWith(inp); inp.focus();
    let finished = false;
    const done = async save => {
        if (finished) return; finished = true;
        const v = inp.value.trim();
        try { if (save && v && v !== old) await memFetch('/' + kind + '/' + row.dataset.id, 'PUT', kind === 'episodes' ? { summary: v } : { text: v }); } catch (e) { memNote(e.message); }
        memRefresh();
    };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false); });
    inp.addEventListener('blur', () => done(true));
}
function memNote(text) { const r = $('mem-result'); if (r) r.textContent = text; }

async function memAction(el) {
    const act = el.dataset.act, row = el.closest('.mem-item');
    try {
        if (act === 'edit') { memEdit(el, row); return; }
        if (act === 'add') {
            const inp = $('mem-new'), v = inp.value.trim();
            if (!v) { inp.focus(); return; }
            await memFetch('/' + el.dataset.kind, 'POST', { text: v });
        } else if (act === 'pin') await memFetch('/facts/' + row.dataset.id, 'PUT', { pinned: row.dataset.flag !== '1' });
        else if (act === 'done') await memFetch('/followups/' + row.dataset.id, 'PUT', { done: row.dataset.flag !== '1' });
        else if (act === 'del') await memFetch('/' + row.dataset.kind + '/' + row.dataset.id, 'DELETE');
        else if (act === 'import') { $('mem-file').click(); return; }
        else if (act === 'flush') {
            el.disabled = true; memNote('整理中⋯⋯');
            const r = await memFetch('/flush?wait=1', 'POST');
            await memRefresh(); memNote(r.processed ? '已整理 ' + r.processed + ' 則對話。' : (r.left ? '暫時整理不了，稍後會自動再試。' : '沒有需要整理的對話。'));
            return;
        } else if (act === 'reset') {
            await memFetch('/reset', 'POST', { confirm: '忘記' });
            await memRefresh(); memNote('已全部忘記。');
            appendMessage('她把所有記憶都清掉了。', 'sys-msg');
            return;
        }
        await memRefresh();
    } catch (e) { memNote(e.message); }
}

async function memPoll() {
    if (!document.body.classList.contains('online')) return;
    try {
        const j = await (await fetch('/api/memory/events?after=' + (mem.lastEvent === null ? -1 : mem.lastEvent))).json();
        const first = mem.lastEvent === null;
        mem.lastEvent = j.last;
        if (first) return;
        const LABEL = { add: '記住了：', update: '更新了：', remove: '忘記了：', followup: '她想之後問你：', kept: '她想忘掉這件事，但它是釘選的，所以沒有動：' };
        j.events.forEach(ev => appendMessage('<span class="mem-tag">記憶</span>' + (LABEL[ev.kind] || '') + escapeHtml(ev.text), 'mem-msg'));
        if (j.events.length && $('memory-dialog').classList.contains('open')) memRefresh();
    } catch (e) {}
}

async function greetOnConnect() {   // 連線時她根據記憶和時間打招呼
    if (watch.active || isProcessingAPI) return;
    setState('thinking');
    try {
        const d = await (await fetch('/api/memory/greet', { method: 'POST' })).json();
        if (!d.reply) { setState('idle'); return; }
        appendMessage(d.reply, 'ai-msg');
        playAudioQueue(d.queue);
    } catch (e) { setState('idle'); }
}

function initMemoryUI() {
    const body = $('mem-body');
    body.addEventListener('click', e => { const el = e.target.closest('[data-act]'); if (el && !el.disabled) memAction(el); });
    body.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'mem-new') { const b = body.querySelector('[data-act="add"]'); if (b) b.click(); } });
    body.addEventListener('input', e => { if (e.target.id === 'mem-confirm') $('mem-reset').disabled = e.target.value.trim() !== '忘記'; });
    body.addEventListener('change', async e => {
        try {
            if (e.target.id === 'mem-enabled') { await memFetch('/settings', 'POST', { enabled: e.target.checked }); await memRefresh(); }
            else if (e.target.id === 'mem-file' && e.target.files[0]) {
                const r = await memFetch('/import', 'POST', JSON.parse(await e.target.files[0].text()));
                await memRefresh(); const a = r.added; memNote('匯入完成：新增 ' + a.facts + ' 條事實、' + a.episodes + ' 則回憶、' + a.followups + ' 件想問的事。');
            }
        } catch (err) { memNote(err.message || '匯入失敗'); }
    });
    document.querySelector('.mem-tabs').addEventListener('click', e => { const t = e.target.closest('.mem-tab'); if (t) { mem.tab = t.dataset.tab; renderMemory(); } });
    $('memory-dialog').addEventListener('pointerdown', e => { if (e.target === $('memory-dialog')) closeMemory(); });
    window.addEventListener('keydown', e => { if (e.key === 'Escape' && $('memory-dialog').classList.contains('open')) closeMemory(); });
    setInterval(memPoll, 6000);
    window.addEventListener('pagehide', () => { try { navigator.sendBeacon('/api/memory/flush'); } catch (err) {} });   // 關閉頁面時，請伺服器把剛才的對話整理成記憶
}
