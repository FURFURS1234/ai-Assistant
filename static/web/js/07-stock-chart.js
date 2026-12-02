// Amadeus 前端 - K 線圖（canvas）
// 這些檔案共用同一個全域範圍，載入順序見 templates/web_amadeus.html

// ==========================================
// K 線圖（canvas）：紅漲綠跌。設定存在這個瀏覽器的 localStorage。
// ==========================================
const CK_KEY = 'amadeusStockChart';
const CK_UP = '#ff5a5f', CK_DN = '#2fd699', CK_TXT = 'rgba(190,204,226,0.82)', CK_GRID = 'rgba(160,180,210,0.07)', CK_LINE = '#ffb84d';
const CK_TFS = [['1', '1分'], ['5', '5分'], ['15', '15分'], ['30', '30分'], ['60', '60分'], ['D', '日']];
const CK_DEF = {
    sym: '', tf: '5', n: 300, vol: true, count: 80,
    ma: [
        { p: 5, c: '#ffffff', on: true }, { p: 10, c: '#ffd400', on: true }, { p: 20, c: '#7ed321', on: true },
        { p: 60, c: '#1ea7ff', on: true }, { p: 100, c: '#d94bff', on: true }, { p: 200, c: '#ff3b5c', on: true }
    ],
    lines: {}, size: null
};
const ck = { cfg: null, sym: '', tf: '5', bars: [], ma: [], view: { count: 80, off: 0 }, hover: null, draw: false, drag: null,
             ptrs: new Map(), pinch: null, W: 0, H: 0, dpr: 1, L: null, seq: 0, timer: null, name: '', readHtml: '', saveT: 0 };

function ckLoadCfg() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem(CK_KEY) || '{}') || {}; } catch (e) {}
    const c = JSON.parse(JSON.stringify(CK_DEF));
    if (typeof s.sym === 'string') c.sym = s.sym;
    if (CK_TFS.some(t => t[0] === s.tf)) c.tf = s.tf;
    if (Number.isFinite(s.n)) c.n = clamp(Math.round(s.n), 20, 2000);
    if (typeof s.vol === 'boolean') c.vol = s.vol;
    if (Number.isFinite(s.count)) c.count = clamp(Math.round(s.count), 8, 2000);
    if (Array.isArray(s.ma)) {
        c.ma = s.ma.slice(0, 8).filter(m => m && Number.isFinite(m.p))
            .map(m => ({ p: clamp(Math.round(m.p), 1, 500), c: /^#[0-9a-f]{6}$/i.test(m.c) ? m.c : '#ffffff', on: m.on !== false }));
    }
    if (s.lines && typeof s.lines === 'object') {
        for (const k in s.lines) if (Array.isArray(s.lines[k])) c.lines[k] = s.lines[k].filter(x => Number.isFinite(x) && x > 0).slice(0, 20);
    }
    if (s.size && Number.isFinite(s.size.w) && Number.isFinite(s.size.h)) c.size = { w: s.size.w, h: s.size.h };
    return c;
}
function ckSave() { try { localStorage.setItem(CK_KEY, JSON.stringify(ck.cfg)); } catch (e) {} }
function ckSaveSoon() { clearTimeout(ck.saveT); ck.saveT = setTimeout(ckSave, 400); }
function ckChartCtx() {
    return { tf: ck.tf, ma: ck.cfg.ma.filter(m => m.on).map(m => m.p), lines: (ck.cfg.lines[ck.sym] || []).slice() };
}

// ---- 資料 ----
function ckMaxP() { return Math.max(0, ...ck.cfg.ma.filter(m => m.on).map(m => m.p)); }
function ckRecalc() {
    const cl = ck.bars.map(b => b[4]), n = cl.length;
    ck.ma = ck.cfg.ma.map(m => {
        const out = new Array(n).fill(null);
        if (!m.on) return out;
        let sum = 0;
        for (let i = 0; i < n; i++) {
            sum += cl[i];
            if (i >= m.p) sum -= cl[i - m.p];
            if (i >= m.p - 1) out[i] = sum / m.p;
        }
        return out;
    });
}
function ckClamp() {
    const v = ck.view, n = ck.bars.length, base = Math.max(0, n - ck.cfg.n), avail = n - base;
    v.count = clamp(v.count, 8, Math.max(8, avail + 3));
    v.off = clamp(v.off, 0, Math.max(0, avail + 5 - v.count));
}
async function ckFetch(full) {
    const sym = ck.sym, tf = ck.tf;
    if (!sym) return;
    const key = sym + '|' + tf, last = ck.bars.length ? ck.bars[ck.bars.length - 1][0] : 0;
    const limit = Math.min(3000, ck.cfg.n + ckMaxP());
    const url = '/api/stock/bars?symbol=' + encodeURIComponent(sym) + '&tf=' + tf + (full || !last ? '&limit=' + limit : '&since=' + last);
    const seq = ++ck.seq;
    try {
        const res = await fetch(url, { cache: 'no-store' });
        const d = await res.json();
        if (seq !== ck.seq || key !== ck.sym + '|' + ck.tf || d.error) return;      // 已經換標的或週期了，這份回應作廢
        ck.name = d.name || ck.name;
        if (full || d.reset || !last) {
            ck.bars = d.bars;
        } else if (d.bars.length) {
            const oldLen = ck.bars.length;
            while (ck.bars.length && ck.bars[ck.bars.length - 1][0] >= d.bars[0][0]) ck.bars.pop();
            Array.prototype.push.apply(ck.bars, d.bars);
            const added = ck.bars.length - oldLen;
            if (added > 0 && ck.view.off > 0.01) ck.view.off += added;                 // 你正在看舊的 K 棒時，新 K 棒不要把畫面推走
            const cap = limit + 600;
            if (ck.bars.length > cap) ck.bars.splice(0, ck.bars.length - cap);
        }
        ckRecalc(); ckClamp(); ckUpdateEmpty(); ckDraw();
        if (!$('ck-pop-lines').hidden) ckRenderLines();
    } catch (e) {}
}
function ckUpdateEmpty() {
    const el = $('ck-empty');
    if (!ck.sym) el.textContent = stock.wl.length ? '選一檔標的來看 K 線' : '請先在「自選股」加入標的';
    else if (!ck.bars.length) el.innerHTML = '還沒有 ' + escapeHtml(ck.sym) + ' 的 ' + escapeHtml((CK_TFS.find(t => t[0] === ck.tf) || [0, ''])[1]) + ' K 棒。<br>報價進來後會自動累積；歷史 K 棒需要由報價來源（stock_feed.py）回補。';
    else el.textContent = '';
}

// ---- 選標的、週期 ----
function ckSetSym(sym) {
    if (!sym) return;
    ck.sym = sym; ck.cfg.sym = sym; ck.bars = []; ck.ma = []; ck.name = ''; ck.hover = null;
    ck.view = { count: ck.cfg.count, off: 0 };
    ck.seq++;
    if ($('ck-sym').value !== sym) $('ck-sym').value = sym;
    ckSave(); ckRenderLines(); ckUpdateEmpty(); ckDraw(); ckFetch(true); ckHead();
}
function ckSetTf(tf) {
    ck.tf = tf; ck.cfg.tf = tf; ck.bars = []; ck.ma = []; ck.hover = null;
    ck.view = { count: ck.cfg.count, off: 0 };
    ck.seq++;
    $('ck-tf').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.tf === tf));
    ckSave(); ckUpdateEmpty(); ckDraw(); ckFetch(true);
}
async function ckGo() {
    const inp = $('ck-code'), code = inp.value.trim().toUpperCase();
    if (!code) return;
    if (!stock.wl.includes(code) && !(await skWatchlist({ add: code }))) return;
    inp.value = '';
    if (!stock.wl.includes(code)) { stock.wl.push(code); ckSyncSymbols(); }
    ckSetSym(code);
}
function ckSyncSymbols() {
    const wl = stock.wl;
    const html = wl.map(s => { const q = stock.quotes[s]; return '<option value="' + escapeHtml(s) + '">' + escapeHtml(s + (q && q.name ? ' ' + q.name : '')) + '</option>'; }).join('');
    ['ck-sym', 'pa-sym'].forEach(id => {
        const el = $(id);
        if (el.dataset.h === html) return;
        const cur = el.value;
        el.innerHTML = html; el.dataset.h = html;
        if (wl.includes(cur)) el.value = cur;
    });
    if (ck.sym && !wl.includes(ck.sym)) {                    // 這檔被移出自選股了
        ck.sym = ''; ck.bars = []; ck.ma = []; ck.seq++;
        ckUpdateEmpty(); ckDraw(); ckRenderLines();
    }
    if (!ck.sym && wl.length && stock.open && $('stock-win').dataset.v === 'chart') ckSetSym(wl.includes(ck.cfg.sym) ? ck.cfg.sym : wl[0]);
    else if (ck.sym && $('ck-sym').value !== ck.sym) $('ck-sym').value = ck.sym;
}
function ckEnter() {
    if (!ck.sym) {
        const s = stock.wl.includes(ck.cfg.sym) ? ck.cfg.sym : stock.wl[0];
        if (s) ckSetSym(s);
    } else ckFetch(true);
    clearInterval(ck.timer);
    ck.timer = setInterval(() => ckFetch(false), 1500);
    ckUpdateEmpty();
}
function ckLeave() { clearInterval(ck.timer); ck.timer = null; }

// ---- 繪圖 ----
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function ckTW(t) {
    const d = new Date((t + 8 * 3600) * 1000);
    return { y: d.getUTCFullYear(), mo: pad2(d.getUTCMonth() + 1), d: pad2(d.getUTCDate()), h: pad2(d.getUTCHours()), mi: pad2(d.getUTCMinutes()) };
}
function ckTimeStr(t) { const x = ckTW(t); return ck.tf === 'D' ? x.y + '/' + x.mo + '/' + x.d : x.mo + '/' + x.d + ' ' + x.h + ':' + x.mi; }
function ckNiceStep(raw) {
    if (!(raw > 0)) return 1;
    const e = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / e;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * e;
}
function ckLayout() {
    const W = ck.W, H = ck.H, axisW = 62, timeH = 30, padT = 16, bodyH = Math.max(40, H - timeH - padT);
    const volOn = ck.cfg.vol, volH = volOn ? Math.round(bodyH * 0.2) : 0, gap = volOn ? 8 : 0;
    return { W, H, axisW, timeH, volOn, plotW: Math.max(10, W - axisW), priceT: padT, priceB: padT + bodyH - volH - gap, volT: padT + bodyH - volH, volB: padT + bodyH };
}
function ckTag(g, text, x, y, w, fill, fg, stroke) {
    g.fillStyle = fill; g.fillRect(x, y - 8, w, 16);
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1; g.strokeRect(x + 0.5, y - 7.5, w - 1, 15); }
    g.fillStyle = fg; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(text, x + 4, y + 0.5);
}
function ckHoverIdx() {
    const L = ck.L, h = ck.hover;
    if (!L || !h || !ck.bars.length || h.x < 0 || h.x > L.plotW) return null;
    return clamp(Math.floor(L.left + h.x / L.bw), 0, ck.bars.length - 1);
}
function ckDraw() {
    const cv = $('ck-canvas');
    if (!cv || !ck.W || !ck.H) return;
    const g = cv.getContext('2d');
    g.setTransform(ck.dpr, 0, 0, ck.dpr, 0, 0);
    g.clearRect(0, 0, ck.W, ck.H);
    g.font = '11px "Chakra Petch", ui-sans-serif, system-ui, "Noto Sans TC", sans-serif';
    const L = ck.L = ckLayout(), bars = ck.bars, n = bars.length, v = ck.view;
    if (!n) { ckReadout(null); return; }
    const bw = L.plotW / v.count, left = n + 3 - v.off - v.count;
    const i0 = Math.max(0, Math.floor(left)), i1 = Math.min(n - 1, Math.ceil(left + v.count) - 1);
    if (i1 < i0) return;
    let hi = -Infinity, lo = Infinity, vmax = 0, hiI = i0, loI = i0;
    for (let i = i0; i <= i1; i++) {
        const b = bars[i];
        if (b[2] > hi) { hi = b[2]; hiI = i; }
        if (b[3] < lo) { lo = b[3]; loI = i; }
        if (b[5] > vmax) vmax = b[5];
    }
    const pad = (hi - lo) * 0.1 || hi * 0.002 || 1, pmax = hi + pad, pmin = lo - pad, ph = L.priceB - L.priceT;
    const X = i => (i - left + 0.5) * bw, Y = p => L.priceT + (pmax - p) / (pmax - pmin) * ph;
    Object.assign(L, { bw, left, i0, i1, pmax, pmin, X, Y, P: y => pmax - (y - L.priceT) / ph * (pmax - pmin) });
    const bwid = Math.max(1, Math.floor(bw * 0.72)), half = Math.floor(bwid / 2);

    // 價格格線與右側價格軸
    const step = ckNiceStep((pmax - pmin) / 5), dec = clamp(-Math.floor(Math.log10(step)), 0, 3);
    g.lineWidth = 1; g.textBaseline = 'middle'; g.textAlign = 'left';
    for (let k = Math.ceil(pmin / step); k * step <= pmax; k++) {
        const p = k * step, y = Math.round(Y(p)) + 0.5;
        g.strokeStyle = CK_GRID; g.beginPath(); g.moveTo(0, y); g.lineTo(L.plotW, y); g.stroke();
        g.fillStyle = CK_TXT; g.fillText(p.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }), L.plotW + 6, y);
    }
    // 時間軸
    g.textAlign = 'center';
    const every = Math.max(1, Math.ceil(80 / bw));
    let lastKey = '';
    for (let i = Math.ceil(i0 / every) * every; i <= i1; i += every) {
        const x = X(i);
        if (x < 16 || x > L.plotW - 16) continue;
        const t = ckTW(bars[i][0]);
        const l1 = ck.tf === 'D' ? t.mo + '/' + t.d : t.h + ':' + t.mi, key = ck.tf === 'D' ? String(t.y) : t.mo + '/' + t.d;
        g.strokeStyle = CK_GRID; g.beginPath(); g.moveTo(Math.round(x) + 0.5, L.priceT); g.lineTo(Math.round(x) + 0.5, L.volB); g.stroke();
        g.fillStyle = CK_TXT; g.fillText(l1, x, L.volB + 12);
        if (key !== lastKey) g.fillText(key, x, L.volB + 25);
        lastKey = key;
    }
    // 成交量
    if (L.volOn && vmax > 0) {
        for (let i = i0; i <= i1; i++) {
            const b = bars[i], h = Math.max(1, b[5] / vmax * (L.volB - L.volT));
            g.fillStyle = b[4] >= b[1] ? 'rgba(255,59,59,0.55)' : 'rgba(31,224,106,0.55)';
            g.fillRect(Math.round(X(i)) - half, L.volB - h, bwid, h);
        }
    }
    // K 棒與均線（限制在價格區內）
    g.save();
    g.beginPath(); g.rect(0, L.priceT - 2, L.plotW, ph + 4); g.clip();
    for (let i = i0; i <= i1; i++) {
        const b = bars[i], x = Math.round(X(i)), col = b[4] >= b[1] ? CK_UP : CK_DN;
        g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
        g.beginPath(); g.moveTo(x + 0.5, Y(b[2])); g.lineTo(x + 0.5, Y(b[3])); g.stroke();
        const yo = Y(b[1]), yc = Y(b[4]);
        g.fillRect(x - half, Math.min(yo, yc), bwid, Math.max(1, Math.abs(yo - yc)));
    }
    ck.cfg.ma.forEach((m, j) => {
        const arr = ck.ma[j];
        if (!m.on || !arr) return;
        g.strokeStyle = m.c; g.lineWidth = 1.3; g.beginPath();
        let pen = false;
        for (let i = i0; i <= i1; i++) {
            if (arr[i] == null) { pen = false; continue; }
            if (pen) g.lineTo(X(i), Y(arr[i])); else { g.moveTo(X(i), Y(arr[i])); pen = true; }
        }
        g.stroke();
    });
    g.restore();
    // 可見範圍的最高、最低
    const mark = (i, p, up) => {
        const txt = (up ? '↑ ' : '↓ ') + skFmt(p), w = g.measureText(txt).width;
        g.fillStyle = up ? CK_UP : CK_DN; g.textAlign = 'left'; g.textBaseline = 'middle';
        g.fillText(txt, clamp(X(i) - w / 2, 2, L.plotW - w - 2), up ? Y(p) - 9 : Y(p) + 9);
    };
    mark(hiI, hi, true); mark(loI, lo, false);
    // 水平線（實心標籤＝已設到價通知）
    (ck.cfg.lines[ck.sym] || []).forEach(px => {
        let y = Y(px), arrow = '';
        if (y < L.priceT + 8) { y = L.priceT + 8; arrow = '▲ '; } else if (y > L.priceB - 8) { y = L.priceB - 8; arrow = '▼ '; }
        const yy = Math.round(y) + 0.5, armed = paHas(ck.sym, px);
        g.setLineDash([6, 4]); g.strokeStyle = CK_LINE; g.lineWidth = 1;
        g.beginPath(); g.moveTo(0, yy); g.lineTo(L.plotW, yy); g.stroke(); g.setLineDash([]);
        ckTag(g, arrow + skFmt(px), L.plotW + 2, yy, L.axisW - 4, armed ? CK_LINE : 'rgba(16,24,38,0.95)', armed ? '#1a1200' : CK_LINE, CK_LINE);
    });
    // 最新價
    const lb = bars[n - 1], ly = Y(lb[4]);
    if (ly >= L.priceT && ly <= L.priceB) {
        const col = lb[4] >= (n > 1 ? bars[n - 2][4] : lb[1]) ? CK_UP : CK_DN;
        g.setLineDash([3, 3]); g.strokeStyle = col; g.lineWidth = 1;
        g.beginPath(); g.moveTo(0, Math.round(ly) + 0.5); g.lineTo(L.plotW, Math.round(ly) + 0.5); g.stroke(); g.setLineDash([]);
        ckTag(g, skFmt(lb[4]), L.plotW + 2, Math.round(ly) + 0.5, L.axisW - 4, col, '#fff');
    }
    // 十字線
    const hi2 = ckHoverIdx(), h = ck.hover;
    if (hi2 != null && h) {
        const x = Math.round(X(hi2)) + 0.5;
        g.setLineDash([4, 4]); g.strokeStyle = 'rgba(220,230,245,0.55)'; g.lineWidth = 1;
        g.beginPath(); g.moveTo(x, L.priceT); g.lineTo(x, L.volB); g.stroke();
        if (h.y >= L.priceT && h.y <= L.priceB) {
            g.beginPath(); g.moveTo(0, Math.round(h.y) + 0.5); g.lineTo(L.plotW, Math.round(h.y) + 0.5); g.stroke();
            g.setLineDash([]);
            ckTag(g, skFmt(Math.round(L.P(h.y) * 100) / 100), L.plotW + 2, Math.round(h.y) + 0.5, L.axisW - 4, '#cfd8e6', '#0b1220');
        }
        g.setLineDash([]);
        const ts = ckTimeStr(bars[hi2][0]), tw = g.measureText(ts).width + 10;
        g.fillStyle = '#cfd8e6'; g.fillRect(clamp(x - tw / 2, 0, L.plotW - tw), L.volB + 2, tw, 16);
        g.fillStyle = '#0b1220'; g.textAlign = 'center'; g.fillText(ts, clamp(x, tw / 2, L.plotW - tw / 2), L.volB + 10.5);
    }
    ckReadout(hi2);
}
function ckReadout(i) {
    const n = ck.bars.length;
    let html = '';
    if (ck.draw) {
        html = '<span class="t">點一下圖表，在該價位放置水平線（觸控：按住後拖到位置再放開）</span>';
    } else if (n) {
        if (i == null || i < 0 || i >= n) i = n - 1;
        const b = ck.bars[i], prev = i > 0 ? ck.bars[i - 1][4] : b[1], chg = b[4] - prev, pct = prev ? chg / prev * 100 : 0;
        const cl = x => x > prev ? 'u' : x < prev ? 'd' : '', cc = chg > 0 ? 'u' : chg < 0 ? 'd' : '', sg = chg > 0 ? '+' : '';
        html = '<span class="t">' + ckTimeStr(b[0]) + '</span>'
            + '<span>開 <b class="' + cl(b[1]) + '">' + skFmt(b[1]) + '</b></span>'
            + '<span>高 <b class="' + cl(b[2]) + '">' + skFmt(b[2]) + '</b></span>'
            + '<span>低 <b class="' + cl(b[3]) + '">' + skFmt(b[3]) + '</b></span>'
            + '<span>收 <b class="' + cl(b[4]) + '">' + skFmt(b[4]) + '</b></span>'
            + '<span class="' + cc + '">' + sg + skFmt(chg) + ' (' + sg + pct.toFixed(2) + '%)</span>'
            + '<span>量 ' + skFmt(b[5]) + '</span><br>'
            + ck.cfg.ma.map((m, j) => (m.on && ck.ma[j] && ck.ma[j][i] != null) ? '<span style="color:' + m.c + '">MA 收 ' + m.p + ' ' + skFmt(ck.ma[j][i]) + '</span>' : '').join('');
    }
    if (html !== ck.readHtml) { ck.readHtml = html; $('ck-read').innerHTML = html; }
}

// ---- 縮放、拖曳、水平線 ----
function ckPt(e) { const r = $('ck-canvas').getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
function ckZoomTo(count, ax) {
    const L = ck.L, v = ck.view, n = ck.bars.length;
    if (!L || !n) return;
    const idxAt = L.left + ax / L.bw;
    v.count = count; ckClamp();
    const left2 = idxAt - ax / (L.plotW / v.count);
    v.off = n + 3 - (left2 + v.count); ckClamp();
    ck.cfg.count = Math.round(v.count); ckSaveSoon(); ckDraw();
}
function ckHitLine(p) {
    const L = ck.L;
    if (!L || !L.Y || p.x > L.plotW) return -1;
    let best = -1, bd = 7;
    (ck.cfg.lines[ck.sym] || []).forEach((px, i) => { const d = Math.abs(L.Y(px) - p.y); if (d < bd) { bd = d; best = i; } });
    return best;
}
function ckAddLine(price) {
    if (!ck.sym || !Number.isFinite(price) || price <= 0) return false;
    price = Math.round(price * 100) / 100;
    const ls = (ck.cfg.lines[ck.sym] = ck.cfg.lines[ck.sym] || []);
    if (ls.length >= 20) { appendMessage('水平線最多 20 條', 'sys-msg'); return false; }
    if (!ls.includes(price)) ls.push(price);
    ls.sort((a, b) => b - a);
    ck.draw = false; $('ck-draw').classList.remove('on');
    ckSave(); ckRenderLines(); ckDraw();
    return true;
}
function ckRemoveLine(i) {
    const ls = ck.cfg.lines[ck.sym] || [], px = ls[i];
    if (px == null) return;
    ls.splice(i, 1);
    if (paHas(ck.sym, px)) paPost({ remove: { symbol: ck.sym, price: px } });     // 線刪掉，掛在上面的到價通知一起取消
    ckSave(); ckRenderLines(); ckDraw();
}
function ckToggleDraw() {
    ck.draw = !ck.draw;
    $('ck-draw').classList.toggle('on', ck.draw);
    ckPop('');
    $('ck-canvas').style.cursor = ck.draw ? 'crosshair' : '';
    ckReadout(ckHoverIdx());
}
function ckPop(which) {
    const cur = ['set', 'lines'].find(k => !$('ck-pop-' + k).hidden);
    ['set', 'lines'].forEach(k => { $('ck-pop-' + k).hidden = true; });
    if (which && which !== cur) {
        $('ck-pop-' + which).hidden = false;
        if (which === 'set') ckRenderSettings(); else ckRenderLines();
    }
}
function ckRenderSettings() {
    $('ck-n').value = ck.cfg.n; $('ck-vol').checked = ck.cfg.vol;
    $('ck-ma-list').innerHTML = ck.cfg.ma.map((m, i) =>
        '<div class="ck-ma"><input type="checkbox" data-i="' + i + '" data-k="on"' + (m.on ? ' checked' : '') + ' aria-label="啟用"><span>MA</span>'
        + '<input type="number" min="1" max="500" value="' + m.p + '" data-i="' + i + '" data-k="p" aria-label="天數">'
        + '<input type="color" value="' + m.c + '" data-i="' + i + '" data-k="c" aria-label="顏色">'
        + '<button data-del="' + i + '" aria-label="刪除均線">×</button></div>').join('');
}
function ckRenderLines() {
    const ls = ck.cfg.lines[ck.sym] || [], last = ck.bars.length ? ck.bars[ck.bars.length - 1][4] : null;
    $('ck-lines-btn').textContent = '水平線 ' + ls.length;
    if ($('ck-pop-lines').hidden) return;
    $('ck-line-list').innerHTML = ls.map((px, i) =>
        '<div class="ck-line"><b>' + skFmt(px) + '</b><span class="d">' + (last ? (px >= last ? '高於現價 ' : '低於現價 ') + Math.abs((px - last) / last * 100).toFixed(2) + '%' : '') + '</span>'
        + '<button data-bell="' + i + '" class="' + (paHas(ck.sym, px) ? 'on' : '') + '" title="到價通知" aria-label="到價通知"><svg viewBox="0 0 24 24"><path d="M6 17h12l-1.6-2.2V10a4.4 4.4 0 0 0-8.8 0v4.8zM10 20h4"/></svg></button>'
        + '<button data-del="' + i + '" aria-label="刪除">×</button></div>').join('')
        || '<div class="ck-hint">還沒有水平線。按「＋畫線」再點圖表，或在上方輸入價格。</div>';
}

function ckInitCanvas() {
    const wrap = $('ck-wrap'), cv = $('ck-canvas');
    const resize = () => {
        const r = wrap.getBoundingClientRect();
        ck.W = Math.floor(r.width); ck.H = Math.floor(r.height); ck.dpr = Math.min(window.devicePixelRatio || 1, 2);
        cv.width = ck.W * ck.dpr; cv.height = ck.H * ck.dpr; ckDraw();
    };
    if (window.ResizeObserver) new ResizeObserver(resize).observe(wrap); else window.addEventListener('resize', resize);

    cv.addEventListener('pointerdown', e => {
        const p = ckPt(e);
        cv.setPointerCapture(e.pointerId); ck.ptrs.set(e.pointerId, p);
        if (ck.ptrs.size === 2) {
            const [a, b] = Array.from(ck.ptrs.values());
            ck.pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, c0: ck.view.count, cx: (a.x + b.x) / 2 };
            ck.drag = null; return;
        }
        if (!ck.L || !ck.bars.length) return;
        if (ck.draw) { ck.drag = { t: 'draw' }; ck.hover = p; ckDraw(); return; }
        const li = ckHitLine(p), ls = ck.cfg.lines[ck.sym] || [];
        if (li >= 0) ck.drag = { t: 'line', i: li, old: ls[li], moved: false };
        else ck.drag = { t: 'pan', x0: p.x, off0: ck.view.off, moved: false };
        if (e.pointerType !== 'mouse') ck.hover = p;
        ckDraw();
    });
    cv.addEventListener('pointermove', e => {
        const p = ckPt(e);
        if (ck.ptrs.has(e.pointerId)) ck.ptrs.set(e.pointerId, p);
        if (ck.pinch && ck.ptrs.size >= 2) {
            const [a, b] = Array.from(ck.ptrs.values());
            ckZoomTo(ck.pinch.c0 * ck.pinch.d0 / (Math.hypot(a.x - b.x, a.y - b.y) || 1), ck.pinch.cx); return;
        }
        const d = ck.drag;
        if (d && ck.L) {
            if (d.t === 'pan') {
                if (Math.abs(p.x - d.x0) > 2) d.moved = true;
                ck.view.off = d.off0 + (p.x - d.x0) / ck.L.bw; ckClamp();
            } else if (d.t === 'line') {
                const px = Math.round(ck.L.P(clamp(p.y, ck.L.priceT, ck.L.priceB)) * 100) / 100;
                const ls = ck.cfg.lines[ck.sym]; ls[d.i] = px; d.moved = true;
            }
        }
        if (e.pointerType === 'mouse' || d) ck.hover = p;
        const cur = ck.draw ? 'crosshair' : (d && d.t === 'pan' && d.moved) ? 'grabbing' : ckHitLine(p) >= 0 ? 'ns-resize' : '';
        cv.style.cursor = cur;
        ckDraw();
    });
    const up = e => {
        ck.ptrs.delete(e.pointerId);
        if (ck.pinch && ck.ptrs.size < 2) { ck.pinch = null; ck.drag = null; return; }
        const d = ck.drag; ck.drag = null;
        if (!d || !ck.L) return;
        const p = ckPt(e);
        if (d.t === 'draw') {
            if (p.x >= 0 && p.x <= ck.L.plotW && p.y >= ck.L.priceT && p.y <= ck.L.priceB) ckAddLine(ck.L.P(p.y));
            $('ck-canvas').style.cursor = '';
        } else if (d.t === 'line' && d.moved) {
            const ls = ck.cfg.lines[ck.sym], nu = ls[d.i];
            if (d.old !== nu && paHas(ck.sym, d.old)) { paPost({ remove: { symbol: ck.sym, price: d.old } }).then(() => paPost({ add: { symbol: ck.sym, price: nu } })); }
            ls.sort((a, b) => b - a); ckSave(); ckRenderLines();
        } else if (d.t === 'pan') {
            ck.cfg.count = Math.round(ck.view.count); ckSaveSoon();
        }
        ckDraw();
    };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && !ck.drag) { ck.hover = null; ckDraw(); } });
    cv.addEventListener('wheel', e => { e.preventDefault(); ckZoomTo(ck.view.count * (e.deltaY > 0 ? 1.15 : 1 / 1.15), ckPt(e).x); }, { passive: false });
    cv.addEventListener('dblclick', e => { const i = ckHitLine(ckPt(e)); if (i >= 0) ckRemoveLine(i); });
}

function initChartUI() {
    ck.cfg = ckLoadCfg(); ck.tf = ck.cfg.tf; ck.view.count = ck.cfg.count;
    $('stock-win').dataset.v = 'list';
    $('ck-tf').innerHTML = CK_TFS.map(t => '<button data-tf="' + t[0] + '"' + (t[0] === ck.tf ? ' class="on"' : '') + '>' + t[1] + '</button>').join('');
    $('ck-tf').addEventListener('click', e => { const b = e.target.closest('[data-tf]'); if (b && b.dataset.tf !== ck.tf) ckSetTf(b.dataset.tf); });
    $('ck-sym').addEventListener('change', e => ckSetSym(e.target.value));
    $('ck-code').addEventListener('keydown', e => { if (e.key === 'Enter') ckGo(); });

    $('ck-n').addEventListener('change', e => {
        ck.cfg.n = clamp(Math.round(+e.target.value || ck.cfg.n), 20, 2000); e.target.value = ck.cfg.n;
        ckSave(); ckFetch(true);
    });
    $('ck-vol').addEventListener('change', e => { ck.cfg.vol = e.target.checked; ckSave(); ckDraw(); });
    const maEdit = (e, live) => {
        const el = e.target, m = ck.cfg.ma[+el.dataset.i], k = el.dataset.k;
        if (!m || !k || (live && k !== 'c')) return;
        if (k === 'on') m.on = el.checked;
        else if (k === 'p') { m.p = clamp(Math.round(+el.value || m.p), 1, 500); el.value = m.p; }
        else if (k === 'c' && /^#[0-9a-f]{6}$/i.test(el.value)) m.c = el.value;
        ckSave(); ckRecalc(); ckDraw();
        if (!live && k !== 'c') ckFetch(true);          // 天數變大時，需要多載入一些 K 棒才算得出均線
    };
    $('ck-ma-list').addEventListener('change', e => maEdit(e, false));
    $('ck-ma-list').addEventListener('input', e => maEdit(e, true));
    $('ck-ma-list').addEventListener('click', e => {
        const b = e.target.closest('[data-del]');
        if (!b) return;
        ck.cfg.ma.splice(+b.dataset.del, 1); ckSave(); ckRecalc(); ckRenderSettings(); ckDraw();
    });
    $('ck-ma-add').addEventListener('click', () => {
        if (ck.cfg.ma.length >= 8) { appendMessage('均線最多 8 條', 'sys-msg'); return; }
        const used = ck.cfg.ma.map(m => m.p), p = [30, 120, 240, 3, 7, 14, 50, 150, 250].find(x => !used.includes(x)) || 25;
        ck.cfg.ma.push({ p: p, c: '#26c6da', on: true });
        ckSave(); ckRecalc(); ckRenderSettings(); ckDraw(); ckFetch(true);
    });
    $('ck-reset').addEventListener('click', () => {
        const d = JSON.parse(JSON.stringify(CK_DEF));
        ck.cfg.ma = d.ma; ck.cfg.n = d.n; ck.cfg.vol = d.vol; ck.cfg.count = d.count; ck.view = { count: d.count, off: 0 };
        ckSave(); ckRenderSettings(); ckRecalc(); ckDraw(); ckFetch(true);
    });

    const lineAdd = () => { const el = $('ck-line-px'), px = parseFloat(el.value); if (ckAddLine(px)) el.value = ''; };
    $('ck-line-add').addEventListener('click', lineAdd);
    $('ck-line-px').addEventListener('keydown', e => { if (e.key === 'Enter') lineAdd(); });
    $('ck-line-clear').addEventListener('click', () => {
        (ck.cfg.lines[ck.sym] || []).slice().forEach(px => { if (paHas(ck.sym, px)) paPost({ remove: { symbol: ck.sym, price: px } }); });
        ck.cfg.lines[ck.sym] = []; ckSave(); ckRenderLines(); ckDraw();
    });
    $('ck-line-list').addEventListener('click', e => {
        const ls = ck.cfg.lines[ck.sym] || [], bell = e.target.closest('[data-bell]'), del = e.target.closest('[data-del]');
        if (bell) {
            const px = ls[+bell.dataset.bell];
            if (px != null) { if (paHas(ck.sym, px)) paPost({ remove: { symbol: ck.sym, price: px } }); else paArm(ck.sym, px); }
        } else if (del) ckRemoveLine(+del.dataset.del);
    });
    ckInitCanvas();
    skInitGrip();
    ckRenderLines();
}
