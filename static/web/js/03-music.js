// Amadeus 前端 - 背景音樂
// 這些檔案共用同一個全域範圍，載入順序見 templates/web_amadeus.html

// ==========================================
// 背景音樂：內建自動生成的氛圍音樂（無版權）＋ static/music 資料夾裡的檔案
// ==========================================
const MUSIC_VOL_KEY = 'amadeusMusicVol';
const GEN_NAME = '內建氛圍音樂（自動生成）';
const GEN_CHORDS = [[50, 57, 60, 64, 65], [46, 58, 62, 65, 69], [43, 55, 58, 62, 69], [45, 57, 60, 64, 67]];   // Dm9 → Bbmaj9 → Gm9 → Am7
const GEN_SCALE = [74, 76, 77, 79, 81, 84, 86];
const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
const music = { ctx: null, master: null, pad: null, bellIn: null, el: null, sources: [{ type: 'gen', name: GEN_NAME }], src: 0,
                playing: false, mode: 'gen', vol: 0.35, ducked: false, chordIdx: 0, chordT: null, bellT: null, fadeT: null, resumeAfterWatch: false };
try { const v = parseFloat(localStorage.getItem(MUSIC_VOL_KEY)); if (!isNaN(v)) music.vol = clamp(v, 0, 1); } catch (e) {}

function musicLevel() { return music.vol * (music.ducked ? 0.28 : 1); }
function applyMusicLevel() {
    const lv = musicLevel();
    if (music.master) music.master.gain.setTargetAtTime(music.mode === 'gen' && music.playing ? lv : 0, music.ctx.currentTime, 0.3);
    if (music.el) {
        clearInterval(music.fadeT);
        music.fadeT = setInterval(() => {
            const d = lv - music.el.volume;
            if (Math.abs(d) < 0.01) { music.el.volume = clamp(lv, 0, 1); clearInterval(music.fadeT); }
            else music.el.volume = clamp(music.el.volume + d * 0.2, 0, 1);
        }, 40);
    }
}
function duckMusic(on) { if (music.ducked !== on) { music.ducked = on; applyMusicLevel(); } }   // 她說話、你講話時壓低音量

function genEnsure() {
    if (music.ctx) return;
    const ctx = music.ctx = new (window.AudioContext || window.webkitAudioContext)();
    music.master = ctx.createGain(); music.master.gain.value = 0; music.master.connect(ctx.destination);
    const len = Math.floor(ctx.sampleRate * 3.2), buf = ctx.createBuffer(2, len, ctx.sampleRate);   // 殘響：用雜訊做出漸弱的空間感
    for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6); }
    const verb = ctx.createConvolver(); verb.buffer = buf;
    const verbGain = ctx.createGain(); verbGain.gain.value = 0.55; verb.connect(verbGain); verbGain.connect(music.master);
    const dry = ctx.createGain(); dry.gain.value = 0.7; dry.connect(music.master);
    const delay = ctx.createDelay(1.5); delay.delayTime.value = 0.52;
    const fb = ctx.createGain(); fb.gain.value = 0.38; delay.connect(fb); fb.connect(delay); delay.connect(verb);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1100; lp.Q.value = 0.4; lp.connect(dry); lp.connect(verb);
    music.pad = lp;
    music.bellIn = ctx.createGain(); music.bellIn.connect(dry); music.bellIn.connect(delay); music.bellIn.connect(verb);
}
function genChord() {
    if (!music.playing || music.mode !== 'gen') return;
    const ctx = music.ctx, t = ctx.currentTime, ch = GEN_CHORDS[music.chordIdx++ % GEN_CHORDS.length], dur = 10;
    ch.forEach((m, i) => {
        const o = ctx.createOscillator(), g = ctx.createGain(), peak = i === 0 ? 0.20 : 0.075;
        o.type = i === 0 ? 'sine' : 'triangle'; o.frequency.value = mtof(m); o.detune.value = (Math.random() - 0.5) * 12;
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + 3);
        g.gain.setValueAtTime(peak, t + dur - 4); g.gain.linearRampToValueAtTime(0.0001, t + dur + 1);
        o.connect(g); g.connect(music.pad); o.start(t); o.stop(t + dur + 1.2);
    });
    music.chordT = setTimeout(genChord, 8000);
}
function genBell() {
    if (!music.playing || music.mode !== 'gen') return;
    const ctx = music.ctx, t = ctx.currentTime, m = GEN_SCALE[Math.floor(Math.random() * GEN_SCALE.length)];
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = mtof(m);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.11, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + 3.2);
    o.connect(g); g.connect(music.bellIn); o.start(t); o.stop(t + 3.4);
    music.bellT = setTimeout(genBell, 1800 + Math.random() * 3800);
}
function stopGen() { clearTimeout(music.chordT); clearTimeout(music.bellT); if (music.master) music.master.gain.setTargetAtTime(0, music.ctx.currentTime, 0.2); }
function stopFile() { if (music.el) music.el.pause(); }

async function musicPlay() {
    const s = music.sources[music.src] || music.sources[0];
    music.playing = true;
    if (s.type === 'gen') {
        stopFile(); music.mode = 'gen';
        genEnsure();
        try { await music.ctx.resume(); } catch (e) {}
        applyMusicLevel(); genChord(); genBell();
    } else {
        stopGen(); music.mode = 'file';
        if (!music.el) {
            music.el = new Audio();
            music.el.addEventListener('ended', () => musicNext(1));
            music.el.addEventListener('error', () => { music.playing = false; updateMusicUI('無法播放這個檔案'); });
        }
        music.el.src = s.url; music.el.volume = 0;
        music.el.play().catch(() => {});
        applyMusicLevel();
    }
    updateMusicUI();
}
function musicPause() { music.playing = false; stopGen(); stopFile(); updateMusicUI(); }
function musicToggle() { if (music.playing) musicPause(); else musicPlay(); }
function musicNext(dir) {
    const n = music.sources.length;
    music.src = (music.src + (dir || 1) + n) % n;
    $('mp-src').value = String(music.src);
    if (music.playing) { stopGen(); stopFile(); musicPlay(); } else updateMusicUI();
}
function updateMusicUI(msg) {
    const s = music.sources[music.src] || music.sources[0];
    $('music-title').textContent = msg || s.name;
    $('mp-ctrl').classList.toggle('playing', music.playing);
    $('music-btn').classList.toggle('on', music.playing);
}
async function loadMusicList() {
    let files = [];
    try { files = await (await fetch('/api/music')).json(); } catch (e) {}
    const cur = (music.sources[music.src] || {}).url;
    music.sources = [{ type: 'gen', name: GEN_NAME }].concat(files.map(f => ({ type: 'file', name: f.name, url: f.url })));
    const idx = music.sources.findIndex(s => s.url && s.url === cur);
    music.src = idx >= 0 ? idx : (music.sources[music.src] && music.sources[music.src].type === 'gen' ? 0 : Math.min(music.src, music.sources.length - 1));
    const sel = $('mp-src');
    sel.innerHTML = music.sources.map((s, i) => '<option value="' + i + '">' + escapeHtml(s.name) + '</option>').join('');
    sel.value = String(music.src);
    updateMusicUI();
}
async function toggleMusicPop() {
    const pop = $('music-pop');
    if (pop.style.display === 'block') { pop.style.display = 'none'; return; }
    $('watch-pop').style.display = 'none';
    await loadMusicList();
    const r = $('music-btn').getBoundingClientRect();
    pop.style.display = 'block';
    pop.style.left = clamp(r.left, 8, window.innerWidth - 268) + 'px';
    pop.style.top = clamp(r.bottom + 8, 8, Math.max(8, window.innerHeight - pop.offsetHeight - 8)) + 'px';
}
function initMusicUI() {
    const vol = $('mp-vol');
    vol.value = Math.round(music.vol * 100);
    vol.addEventListener('input', e => { music.vol = clamp(e.target.value / 100, 0, 1); applyMusicLevel(); });
    vol.addEventListener('change', () => { try { localStorage.setItem(MUSIC_VOL_KEY, String(music.vol)); } catch (e) {} });
    $('mp-src').addEventListener('change', e => { music.src = parseInt(e.target.value, 10) || 0; if (music.playing) { stopGen(); stopFile(); musicPlay(); } else updateMusicUI(); });
    document.addEventListener('pointerdown', e => {
        const pop = $('music-pop');
        if (pop.style.display === 'block' && !pop.contains(e.target) && !$('music-btn').contains(e.target)) pop.style.display = 'none';
    });
    updateMusicUI();
}
