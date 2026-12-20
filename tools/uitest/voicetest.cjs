/* Voice smoke test: mic tap -> native listening events -> final speech ->
   assistant reply -> TTS -> hands-free follow-up listen. */
const http = require('http'), fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const ROOT = path.resolve(__dirname, '../../app/assets');
// Mirrors the APK: app/src/main/assets is merged over app/assets at build time.
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.woff2': 'font/woff2' };

const store = {
  onboarded: true,
  settings: {
    provider: 'auto', keys: {}, models: {}, speak: true, wake: false,
    voiceLoop: true, sound: false, haptics: false
  },
  messages: [], facts: [], notes: [], tasks: []
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  let f = null;
  for (const r of ROOTS) { const c = path.join(r, p); if (c.startsWith(r) && fs.existsSync(c)) { f = c; break; } }
  if (!f) { res.writeHead(404); res.end(); return; }
  if (p === '/index.html') {
    let html = fs.readFileSync(f, 'utf8');
    html = html.replace('<script src="js/bridge.js">',
      '<script>localStorage.setItem("evoxa.store.v1", ' + JSON.stringify(JSON.stringify(store)) + ');</script>\n<script src="js/bridge.js">');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'text/plain' });
  fs.createReadStream(f).pipe(res);
});

server.listen(0, '127.0.0.1', async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push('jsdom: ' + e.message));
  vc.on('error', (...a) => errors.push('error: ' + a.join(' ')));
  const calls = { listen: 0, stop: 0, speak: [], wake: 0, systemStt: [], continuous: [], barge: [], copies: 0 };
  let winRef = null;

  const dom = await JSDOM.fromURL('http://127.0.0.1:' + server.address().port + '/index.html', {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win) {
      winRef = win;
      const g = { addColorStop() {} };
      win.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
        get: (t, k) => (k === 'createRadialGradient' || k === 'createLinearGradient') ? () => g : () => {}
      });
      win.speechSynthesis = { getVoices: () => [], cancel() {}, speak() {} };
      win.SpeechSynthesisUtterance = function (t) { this.text = t; };
      win.AudioContext = function () { return { currentTime: 0, state: 'running', destination: {}, resume() {},
        createOscillator: () => ({ connect() {}, start() {}, stop() {}, frequency: { value: 0, exponentialRampToValueAtTime() {} } }),
        createGain: () => ({ connect() {}, gain: { value: 0, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } }) }; };
      win.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} });
      win.EvoxaNative = {
        ping: () => 'pong',
        listen: () => {
          calls.listen++;
          setTimeout(() => win.EvoxaNativeEvent('stt', JSON.stringify({ state: 'listening', wake: false })), 5);
        },
        stopListening: () => { calls.stop++; win.EvoxaNativeEvent('stt', JSON.stringify({ state: 'idle' })); },
        speak: (text) => {
          calls.speak.push(text);
          setTimeout(() => win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'queued', chars: text.length })), 5);
          setTimeout(() => win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'start' })), 15);
          setTimeout(() => win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'done' })), 70);
        },
        stopSpeaking: () => win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'stopped' })),
        wake: () => { calls.wake++; },
        pauseWake: () => {},
        configureTts: () => {},
        voices: () => '[]',
        voiceStatus: () => JSON.stringify({ native: true, recognition: true, mic: true, tts: true, speaking: false, systemStt: false }),
        setSystemStt: (on) => { calls.systemStt.push(!!on); },
        setContinuous: (on) => { calls.continuous.push(!!on); },
        setBargeIn: (on) => { calls.barge.push(!!on); },
        voiceLog: () => '12:00:00  engine default\n12:00:01  start manual',
        copyText: () => { calls.copies++; return JSON.stringify({ ok: true }); },
        requestMic: () => 'granted',
        deviceInfo: () => JSON.stringify({ model: 'Test Phone', android: '14', battery: 80, network: 'wifi', volume: 50 }),
        keepAwake: () => {},
        vibrate: () => {}
      };
    }
  });
  const w = dom.window, wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(2500);

  w.EvoxaBridge.http = function (opts) {
    if (opts.onLine) {
      opts.onLine('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Two plus two is four.' } }] }) + '\n\n');
      opts.onLine('data: [DONE]\n\n');
    }
    return Promise.resolve({ status: 200, body: '' });
  };

  // 1) Tap the mic.
  w.document.getElementById('btnVoice').click();
  await wait(120);
  const afterTap = {
    listenCalls: calls.listen,
    state: w.document.getElementById('stateText').textContent,
    live: w.document.getElementById('liveText').textContent,
    micListening: w.document.getElementById('btnVoice').classList.contains('listening')
  };

  // 2) Live partial transcript should be shown.
  w.EvoxaNativeEvent('stt', JSON.stringify({ state: 'speech', wake: false }));
  w.EvoxaNativeEvent('speech', JSON.stringify({ text: 'what is two plus', final: false }));
  await wait(50);
  const partial = w.document.getElementById('liveText').textContent;

  // 3) Final transcript sends the turn.
  w.EvoxaNativeEvent('speech', JSON.stringify({ text: 'What is two plus two?', final: true }));
  await wait(1500);

  // 4) One tap started a continuous session: after the reply it listened again.
  const followUpAt = calls.listen;

  // 5) Tap again stops continuous listening.
  w.document.getElementById('btnVoice').click();
  await wait(80);
  const afterStop = {
    stopCalls: calls.stop,
    state: w.document.getElementById('stateText').textContent,
    micListening: w.document.getElementById('btnVoice').classList.contains('listening')
  };

  // 6) Tap once more restarts it.
  w.document.getElementById('btnVoice').click();
  await wait(80);
  const afterRestart = { listenCalls: calls.listen, micListening: w.document.getElementById('btnVoice').classList.contains('listening') };

  // 7) Phone-voice-input fallback: toggle, log copy, and a full turn.
  w.document.getElementById('swSystemStt').click();
  w.document.getElementById('swSystemStt').click();
  w.document.getElementById('btnVoiceLog').click();
  w.EvoxaNativeEvent('stt', JSON.stringify({ state: 'switching', wake: false }));
  w.EvoxaNativeEvent('stt', JSON.stringify({ state: 'system', wake: false }));
  await wait(80);
  const systemLive = w.document.getElementById('liveText').textContent;
  w.EvoxaNativeEvent('speech', JSON.stringify({ text: 'Open YouTube', final: true }));
  await wait(1500);
  const userMsgs = w.document.querySelectorAll('.msg.user').length;
  const bot = w.document.querySelector('.msg.bot .bubble');

  // 8) Tapping while a continuous turn is active stops it.
  w.document.getElementById('btnVoice').click();
  await wait(80);
  const finalStop = {
    stopCalls: calls.stop,
    state: w.document.getElementById('stateText').textContent,
    micListening: w.document.getElementById('btnVoice').classList.contains('listening')
  };

  // 9) Barge-in: a mic tap while Evoxa is speaking interrupts the answer and
  //    reopens the microphone without ending the session.
  w.document.getElementById('btnVoice').click();
  await wait(80);
  w.EvoxaNativeEvent('tts', JSON.stringify({ state: 'queued', chars: 20 }));
  w.EvoxaNativeEvent('tts', JSON.stringify({ state: 'start' }));
  await wait(40);
  const stopShown = w.document.getElementById('btnSend').classList.contains('is-stop') && !w.document.getElementById('btnStop');
  const beforeBarge = { listen: calls.listen, stop: calls.stop };
  w.document.getElementById('btnVoice').click();
  await wait(80);
  const barge = {
    listenDelta: calls.listen - beforeBarge.listen,
    stopDelta: calls.stop - beforeBarge.stop,
    listening: w.document.getElementById('btnVoice').classList.contains('listening'),
    speaking: w.document.getElementById('btnVoice').classList.contains('speaking'),
    state: w.document.getElementById('stateText').textContent
  };

  // 10) Tapping the active mic button ends continuous listening and restores standby.
  w.document.getElementById('btnVoice').click();
  await wait(80);
  const stopped = {
    stopDelta: calls.stop - beforeBarge.stop,
    listening: w.document.getElementById('btnVoice').classList.contains('listening'),
    stopHidden: !w.document.getElementById('btnSend').classList.contains('is-stop'),
    state: w.document.getElementById('stateText').textContent
  };

  const out = {
    errors,
    stopShown,
    barge,
    stopped,
    bargeToggles: calls.barge,
    afterTap,
    partial,
    reply: bot ? bot.textContent : '',
    state: w.document.getElementById('stateText').textContent,
    speakCalls: calls.speak.length,
    followUpListenCalls: followUpAt,
    wakeCalls: calls.wake,
    listenCountAfterReply: calls.listen,
    systemSttToggles: calls.systemStt,
    continuousToggles: calls.continuous,
    voiceLogCopies: calls.copies,
    systemLive,
    userMsgs,
    afterStop,
    afterRestart,
    finalStop,
    stopShown,
    barge,
    stopped
  };

  // One tap = continuous listening; each reply listens again; tapping stops.
  out.ok = !errors.length &&
    afterTap.listenCalls === 1 &&
    afterTap.micListening &&
    /what is two plus/.test(partial) &&
    /Two plus two is four/.test(out.reply) &&
    calls.speak.length >= 2 &&
    followUpAt === 2 &&
    afterStop.micListening === false &&
    afterStop.stopCalls === 1 &&
    afterRestart.listenCalls === 3 &&
    afterRestart.micListening === true &&
    calls.continuous.join(',') === 'true,false,true,false,true,true,false' &&
    calls.systemStt.join(',') === 'true,false' &&
    calls.copies === 1 &&
    /Phone voice input/.test(systemLive) &&
    userMsgs === 2 &&
    finalStop.micListening === false &&
    finalStop.stopCalls === 2 &&
    stopShown === true &&
    barge.listenDelta === 1 &&
    barge.listening === true &&
    barge.speaking === false &&
    barge.state === 'LISTENING' &&
    stopped.stopDelta === 1 &&
    stopped.listening === false &&
    stopped.stopHidden === true &&
    calls.barge[0] === true &&
    calls.listen === 6;

  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? 0 : 1);
});
