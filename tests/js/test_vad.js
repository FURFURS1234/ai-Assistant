// 持續聆聽（Silero VAD）的前端邏輯測試：在 Node 裡模擬瀏覽器執行 static/web/js/09-vad.js
// 執行：node tests/js/test_vad.js
const vm = require('vm'), fs = require('fs'), assert = require('assert'), path = require('path');
const SRC = path.join(__dirname, '..', '..', 'static', 'web', 'js', '09-vad.js');
const log = [];
const mkEl = () => ({ classList: { _s: new Set(), toggle(c, on) { on ? this._s.add(c) : this._s.delete(c); }, add(c){this._s.add(c)}, remove(c){this._s.delete(c)} }, dataset: { state: 'idle' }, placeholder: '', value: '', title: '' });
const els = { 'vad-btn': mkEl(), 'mic-btn': mkEl(), 'user-input': mkEl(), 'state': mkEl() };
let opts = null, sent = [], fetchBodies = [], fetchReply = { text: '你好嗎' }, sendGate = null;
const rd = chunks => ({ getReader() { let i = 0; return { read: async () => i < chunks.length ? { done: false, value: Buffer.from(chunks[i++]) } : { done: true } }; } });
const ctx = vm.createContext({
  document: { getElementById: id => els[id], createElement: () => { const s = {}; setTimeout(() => s.onload && s.onload(), 0); return s; }, head: { appendChild() {} } },
  window: {}, console: { log() {}, warn: (...a) => log.push('warn:' + a.join(' ')), error: console.error }, setTimeout, clearTimeout, clearInterval, setInterval, Date, Math, Promise, DataView, ArrayBuffer, Blob, Float32Array, TextDecoder,
  performance: { now: () => Date.now() },
  isRecording: false, recognition: null, isProcessingAPI: false, currentAudioSessionId: 0, player: { pause() {}, currentTime: 0 }, duckVideo() {}, currentModel: null,
  setState: k => { els.state.dataset.state = k; }, appendMessage: (h, c) => log.push('msg:' + c + ':' + h), escapeHtml: s => s,
  sendMessage: async () => { const t = els['user-input'].value; els['user-input'].value = ''; sent.push(t); log.push('send-start:' + t); if (sendGate) await sendGate; log.push('send-end:' + t); },
  fetch: async (url, o) => { fetchBodies.push(o.body); log.push('upload');
    if (fetchReply.error) return { ok: true, body: rd([JSON.stringify({ error: fetchReply.error }) + '\n']) };
    const t = typeof fetchReply.text === 'function' ? fetchReply.text() : fetchReply.text;
    const lines = t ? [JSON.stringify({ t }) + '\n'] : []; lines.push(JSON.stringify({ done: true, text: t, ms: 300, first_ms: 100 }) + '\n');
    const j = lines.join(''), cut = Math.floor(j.length / 2); return { ok: true, body: rd([j.slice(0, cut), j.slice(cut)]) }; },
});
ctx.vad = { MicVAD: { new: async o => { opts = o; return { start: async () => {}, pause() {} }; } } }; ctx.window.vad = ctx.vad;
vm.runInContext(fs.readFileSync(SRC, 'utf8'), ctx);
const run = c => vm.runInContext(c, ctx);
const FRAME = new Float32Array(512).fill(0.1);                       // 32ms
const feed = (p, n) => { for (let i = 0; i < n; i++) opts.onFrameProcessed({ isSpeech: p }, FRAME); };
const settle = async () => { await run('vadChain'); await run('vadSendChain'); await new Promise(r => setTimeout(r, 5)); };
const speak = (ms = 640) => { feed(0.9, ms / 32); };
(async () => {
  // --- 純起訖判斷 ---
  const ev = []; const seg = vm.runInContext('new VadSegmenter(VAD_CFG, {onStart:()=>E.push("start"),onRealStart:()=>E.push("real"),onMisfire:()=>E.push("misfire"),onEnd:(a,i)=>E.push(["end",a.length,i.speechMs])})', Object.assign(ctx, { E: ev }) && ctx);
  for (let i = 0; i < 40; i++) seg.feed(0.01, FRAME);                // 靜音 40 格：只保留 pre-pad
  for (let i = 0; i < 20; i++) seg.feed(0.9, FRAME);                 // 說話 20 格（640ms）
  for (let i = 0; i < 40; i++) seg.feed(0.05, FRAME);                // 安靜
  assert.deepStrictEqual(ev.map(e => Array.isArray(e) ? e[0] : e), ['start', 'real', 'end'], 'segmenter events ' + JSON.stringify(ev));
  // 錄音長度 = 開頭 pre-pad(16 格) + 說話 20 格(含觸發那格) 之後的格數 … 結尾只留 tailKeep(8 格)
  assert.strictEqual(ev[2][1], (16 + 20 - 1 + 8) * 512, 'audio length ' + ev[2][1] + ' (pre-pad + speech + tail only)');
  console.log('segmenter ok: events', ev.map(e => Array.isArray(e) ? e[0] : e).join('>'), '| samples', ev[2][1]);

  // --- 啟動 ---
  await run('startVad()');
  assert(run('vadOn') === true && typeof opts.onFrameProcessed === 'function', 'started');
  assert(opts.model === 'v5' && opts.baseAssetPath.includes('vad-web@0.0.29') && opts.onnxWASMBasePath.includes('onnxruntime-web@1.22.0'), 'lib options');
  // 1. 正常說話 → 辨識 → 送出
  speak(); assert(run('isRecording') === true && els.state.dataset.state === 'listening', 'hearing');
  assert(/人聲機率 0\.90.*門檻 0\.35/.test(els['user-input'].placeholder), 'debug placeholder shows probability: ' + els['user-input'].placeholder);
  feed(0.02, 22); await settle();
  assert.deepStrictEqual(sent, ['你好嗎'], 'sent'); assert(run('isRecording') === false, 'released');
  // 2. 背景有「中間機率」的聲音（以前會卡住）→ 700ms 內照樣判定說完
  fetchReply = { text: '中間機率' }; speak(); feed(0.30, 22); await settle();
  assert(sent[1] === '中間機率', 'mid-probability noise does not stall: ' + JSON.stringify(sent));
  // 2b. 【這次修的問題】小聲說話（機率只有 0.4 上下）也要聽得到
  fetchReply = { text: '小聲說' }; feed(0.40, 16); feed(0.02, 22); await settle();
  assert(sent.at(-1) === '小聲說', 'quiet speech (p≈0.4) is heard: ' + JSON.stringify(sent));
  // 2c. 閒置時輸入框會顯示即時機率；真的太小聲（最高 0.2）不會觸發，也不會有上傳
  const nq = fetchBodies.length; feed(0.2, 30); run('vadLastPlaceholder = 0'); feed(0.2, 1); assert(/聽著…（人聲機率 0\.20/.test(els['user-input'].placeholder), 'idle meter: ' + els['user-input'].placeholder);
  assert(fetchBodies.length === nq, 'too-quiet sound does not upload');
  // 2d. 有偵測到但太短 → 告訴使用者原因
  feed(0.6, 4); feed(0.02, 25); run('vadLastPlaceholder = 0'); feed(0.02, 1); assert(/太短或太小.*最高機率 0\.60/.test(els['user-input'].placeholder), 'misfire note: ' + els['user-input'].placeholder);
  // 3. 她正在說話時偵測到聲音（回音）→ 忽略
  els.state.dataset.state = 'speaking'; const n0 = fetchBodies.length;
  speak(); feed(0.02, 25); await settle(); assert(fetchBodies.length === n0, 'echo ignored');
  // 4. 剛說完的回音尾巴 → 忽略；之後恢復
  run('vadLastSpeaking = Date.now()'); els.state.dataset.state = 'idle';
  speak(); feed(0.02, 25); await settle(); assert(fetchBodies.length === n0, 'echo tail ignored');
  run('vadLastSpeaking = Date.now() - 5000'); fetchReply = { text: '恢復了' };
  speak(); feed(0.02, 25); await settle(); assert(sent.at(-1) === '恢復了', 'recovered');
  // 5. 雜音（太短）→ 還原
  feed(0.9, 3); assert(run('isRecording') === true); feed(0.02, 30); await settle();
  assert(run('isRecording') === false && els.state.dataset.state === 'idle', 'misfire restored');
  // 6. 辨識結果空 → 不送
  const ns = sent.length; fetchReply = { text: '' }; speak(); feed(0.02, 25); await settle();
  assert(sent.length === ns && els.state.dataset.state === 'idle' && els['user-input'].value === '', 'empty not sent');
  // 7. 後端錯誤 → 顯示訊息、不卡住
  fetchReply = { error: 'boom' }; speak(); feed(0.02, 25); await settle();
  assert(log.some(l => l.startsWith('msg:sys-msg:語音辨識失敗：boom')) && run('vadPending') === 0, 'error shown');
  // 8. 【這次修的問題】第一句還在等她回覆時，第二句要能馬上上傳辨識
  fetchReply = { text: '第一句' }; let release; sendGate = new Promise(r => release = r); log.length = 0;
  speak(); feed(0.02, 25); await new Promise(r => setTimeout(r, 30));
  assert(log.includes('send-start:第一句') && !log.includes('send-end:第一句'), 'first send is pending');
  fetchReply = { text: '第二句' }; const up0 = fetchBodies.length;
  speak(); feed(0.02, 25); await new Promise(r => setTimeout(r, 30));
  assert(fetchBodies.length === up0 + 1, 'second utterance uploaded while first send still pending');
  assert(!log.includes('send-start:第二句'), 'second send waits its turn');
  release(); sendGate = null; await settle();
  assert(log.indexOf('send-end:第一句') < log.indexOf('send-start:第二句'), 'sends keep order: ' + log.filter(l => l.startsWith('send')).join(','));
  assert(run('vadPending') === 0, 'pending cleared');
  // 9. 一直有聲音 → 30 秒強制切斷
  fetchReply = { text: '很長' }; const n9 = fetchBodies.length; feed(0.9, Math.ceil(30000 / 32) + 2); await settle();
  assert(fetchBodies.length === n9 + 1, 'forced end at max utterance');
  // 10. 頁面太忙警告
  run('vadStartedAt = performance.now() - 5000'); run('vadFrameMs = 0'); run('vadLastLagWarn = 0'); feed(0.01, 1);
  assert(log.some(l => l.startsWith('warn:') && l.includes('落後')), 'lag warning');
  run('stopVad()'); assert(run('vadOn') === false && run('vadTimer') === null);
  console.log('ALL VAD LOGIC TESTS PASSED');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
