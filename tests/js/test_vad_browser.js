// 持續聆聽（Silero VAD）的前端邏輯測試：在 Node 裡模擬瀏覽器執行 static/web/js/09-vad.js
// 執行：node tests/js/test_vad_browser.js
const vm = require('vm'), fs = require('fs'), assert = require('assert'), path = require('path');
const SRC = path.join(__dirname, '..', '..', 'static', 'web', 'js', '09-vad.js');
const log = [];
const mkEl = () => ({ classList: { _s: new Set(), toggle(c, on) { on ? this._s.add(c) : this._s.delete(c); } }, dataset: { state: 'idle' }, placeholder: '', value: '', title: '' });
const els = { 'vad-btn': mkEl(), 'mic-btn': mkEl(), 'user-input': mkEl(), 'state': mkEl() };
let opts = null, sent = [], uploads = 0, recs = [];
class FakeSR { constructor() { this.started = false; recs.push(this); } start() { this.started = true; } abort() { this.started = false; } }
const ctx = vm.createContext({
  document: { getElementById: id => els[id], createElement: () => { const s = {}; setTimeout(() => s.onload && s.onload(), 0); return s; }, head: { appendChild() {} } },
  window: { SpeechRecognition: FakeSR }, console: { log() {}, warn() {}, error: console.error }, setTimeout, clearTimeout, clearInterval, setInterval, Date, Math, Promise, DataView, ArrayBuffer, Blob, Float32Array, TextDecoder,
  performance: { now: () => Date.now() }, isRecording: false, recognition: null, isProcessingAPI: false, currentAudioSessionId: 0, player: { pause() {}, currentTime: 0 }, duckVideo() {}, currentModel: null,
  setState: k => { els.state.dataset.state = k; }, appendMessage: (h, c) => log.push(c + ':' + h), escapeHtml: s => s,
  sendMessage: async () => { sent.push(els['user-input'].value); els['user-input'].value = ''; },
  fetch: async () => { uploads++; throw new Error('should not upload in browser engine'); },
});
ctx.vad = { MicVAD: { new: async o => { opts = o; return { start: async () => {}, pause() {} }; } } }; ctx.window.vad = ctx.vad;
vm.runInContext(fs.readFileSync(SRC, 'utf8'), ctx);
const run = c => vm.runInContext(c, ctx);
const FRAME = new Float32Array(512).fill(0.1);
const feed = (p, n) => { for (let i = 0; i < n; i++) opts.onFrameProcessed({ isSpeech: p }, FRAME); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const res = list => ({ results: list.map(([t, f]) => Object.assign([{ transcript: t }], { isFinal: f })) });
const settle = async () => { await run('vadChain'); await run('vadSendChain'); await sleep(5); };
(async () => {
  assert(run('vadEngine()') === 'browser');
  await run('startVad()');
  assert(recs.length === 1 && recs[0].started && recs[0].lang === 'zh-TW' && recs[0].continuous && recs[0].interimResults, 'recognition started');
  const r = recs[0];
  // 1. 邊說邊顯示，說完後送出（最後一段已定稿 → 不用多等）
  feed(0.9, 20); assert(run('vadHearing'));
  r.onresult(res([['你好', false]])); assert(els['user-input'].value === '你好', 'live text');
  r.onresult(res([['你好嗎', true]]));
  const t0 = Date.now(); feed(0.02, 25); await settle();
  assert.deepStrictEqual(sent, ['你好嗎']); assert(Date.now() - t0 < 400, 'fast ' + (Date.now() - t0));
  // 2. 第二句：同一輪辨識繼續累積，只取走新的
  feed(0.9, 20); r.onresult(res([['你好嗎', true], ['今天天氣', false]]));
  feed(0.02, 25); await settle();   // 最後一段沒定稿 → 等「文字一小段時間沒變」
  assert(sent.at(-1) === '今天天氣', 'only new text: ' + JSON.stringify(sent));
  // 3. 同一段被延伸（沒定稿的那句後來又多了字）→ 只補新增的字
  feed(0.9, 20); r.onresult(res([['你好嗎', true], ['今天天氣', true], ['很好', true]])); feed(0.02, 25); await settle();
  assert(sent.at(-1) === '很好', JSON.stringify(sent));
  // 4. 她在說話時，麥克風收到的字（回音）→ 丟掉
  els.state.dataset.state = 'speaking';
  r.onresult(res([['你好嗎', true], ['今天天氣', true], ['很好', true], ['我是牧瀨紅莉棲', false]]));
  els.state.dataset.state = 'idle'; run('vadLastSpeaking = Date.now() - 5000');
  feed(0.9, 20); r.onresult(res([['你好嗎', true], ['今天天氣', true], ['很好', true], ['我是牧瀨紅莉棲', true], ['謝謝', true]])); feed(0.02, 25); await settle();
  assert(sent.at(-1) === '謝謝', 'echo dropped: ' + JSON.stringify(sent));
  // 5. 雜音（太短）→ 不送，文字丟掉
  const n = sent.length; feed(0.9, 3); r.onresult(res([['咳', true]].concat([]))); feed(0.02, 30); await settle();
  assert(sent.length === n, 'misfire not sent');
  // 6. VAD 說完了但瀏覽器完全沒辨識出字 → 最多等 settleMaxMs 就放棄、不卡住
  run('VAD_CFG.settleMaxMs = 300'); const t1 = Date.now(); feed(0.9, 20); feed(0.02, 25); await settle();
  assert(sent.length === n && run('vadPending') === 0 && els.state.dataset.state === 'idle' && Date.now() - t1 < 900, 'empty result gives up');
  // 7. 瀏覽器辨識自己結束（沉默太久）→ 自動重開，結果從頭算
  r.onend(); await sleep(300); assert(recs.length === 2 && recs[1].started, 'restarted');
  feed(0.9, 20); recs[1].onresult(res([['重新開始', true]])); feed(0.02, 25); await settle();
  assert(sent.at(-1) === '重新開始', JSON.stringify(sent));
  // 8. 沒有麥克風權限 → 停止並提示
  recs[1].onerror({ error: 'not-allowed' }); assert(run('vadOn') === false && log.some(l => l.startsWith('sys-msg:瀏覽器的語音辨識沒有權限')), 'not-allowed handled');
  // 9. 關閉後不再重開
  await run('startVad()'); const c = recs.length; run('stopVad()'); await sleep(300); assert(recs.length === c, 'no restart after stop');
  // 10. 瀏覽器不支援 → 自動改用 gemini
  ctx.window.SpeechRecognition = undefined; assert(run('vadEngine()') === 'gemini');
  assert(uploads === 0, 'never uploaded');
  console.log('BROWSER ENGINE TESTS PASSED');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
