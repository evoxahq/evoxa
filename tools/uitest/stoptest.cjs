/* STOP regression: a text/thinking turn must be aborted, not just hidden.
   Covers the floating STOP button, notification STOP, and barge-in while the
   reply is still being generated. */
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
    voiceLoop: false, sound: false, haptics: false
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
  const calls = { httpStart: [], aborts: [], speak: [], stopSpeak: 0, listen: 0, stopListen: 0 };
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
        listen: () => { calls.listen++; win.EvoxaNativeEvent('stt', JSON.stringify({ state: 'listening', wake: false })); },
        stopListening: () => { calls.stopListen++; win.EvoxaNativeEvent('stt', JSON.stringify({ state: 'idle' })); },
        speak: (text) => {
          calls.speak.push(text);
          setTimeout(() => win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'start' })), 10);
          setTimeout(() => win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'done' })), 40);
        },
        stopSpeaking: () => { calls.stopSpeak++; win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'stopped' })); },
        wake: () => {}, pauseWake: () => {}, configureTts: () => {},
        voices: () => '[]',
        voiceStatus: () => JSON.stringify({ native: true, recognition: true, mic: true, tts: true, speaking: false, systemStt: false }),
        setSystemStt: () => {}, setContinuous: () => {}, setBargeIn: () => {}, setBusy: () => {},
        voiceLog: () => '', copyText: () => '{}', requestMic: () => 'granted',
        deviceInfo: () => JSON.stringify({ model: 'Test Phone', android: '14', battery: 80, network: 'wifi', volume: 50 }),
        keepAwake: () => {}, vibrate: () => {},
        // The first request stalls until aborted; later requests answer normally.
        httpStart: (id, url, method, headers, body) => {
          calls.httpStart.push(id);
          if (calls.httpStart.length === 2) {
            setTimeout(() => {
              win.EvoxaNativeEvent('httpLine', JSON.stringify({ id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Second reply is here.' } }] }) }));
              win.EvoxaNativeEvent('httpLine', JSON.stringify({ id, line: 'data: [DONE]' }));
              win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
            }, 10);
          }
          return true;
        },
        httpAbort: (id) => {
          calls.aborts.push(id);
          setTimeout(() => win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, error: 'aborted' })), 10);
        }
      };
    }
  });
  const w = dom.window, wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(2500);
  const $ = id => w.document.getElementById(id);
  const send = (text) => {
    $('input').value = text;
    $('btnSend').click();
  };
  const state = () => $('stateText').textContent;

  // 1) Start a text-mode turn that never completes.
  const botBefore = w.document.querySelectorAll('.msg.bot').length;
  send('Explain recursion in detail');
  await wait(120);
  const thinking = {
    state: state(),
    stopShown: $('btnSend').classList.contains('is-stop') && !$('btnStop'),
    typingShown: !$('typing').hidden,
    requests: calls.httpStart.length
  };

  // 2) Integrated STOP (on #btnSend) must abort the request and leave no late answer.
  $('btnSend').click();
  await wait(250);
  const stopped = {
    state: state(),
    stopHidden: !$('btnSend').classList.contains('is-stop'),
    typingHidden: $('typing').hidden,
    aborts: calls.aborts.length,
    speakCalls: calls.speak.length,
    botDelta: w.document.querySelectorAll('.msg.bot').length - botBefore
  };

  // 3) A late event from the aborted request is ignored.
  if (calls.aborts.length) {
    w.EvoxaNativeEvent('httpLine', JSON.stringify({ id: calls.aborts[0], line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'LATE ANSWER' } }] }) }));
    w.EvoxaNativeEvent('httpDone', JSON.stringify({ id: calls.aborts[0], status: 200 }));
  }
  await wait(120);
  const late = {
    hasLate: /LATE ANSWER/.test(w.document.body.textContent),
    speakCalls: calls.speak.length,
    state: state()
  };

  // 4) The next request still works normally after a stop.
  send('Say hi again');
  await wait(300);
  const next = {
    state: state(),
    requests: calls.httpStart.length,
    reply: (w.document.querySelector('.msg.bot:last-of-type .bubble') || {}).textContent || '',
    stopHidden: !$('btnSend').classList.contains('is-stop')
  };

  // 5) Notification STOP also cancels a stalled turn.
  send('Another long question');
  await wait(120);
  const beforeNotify = calls.aborts.length;
  w.EvoxaNativeEvent('stt', JSON.stringify({ state: 'idle', stop: true }));
  await wait(250);
  const notifyStop = {
    state: state(),
    aborts: calls.aborts.length - beforeNotify,
    stopHidden: !$('btnSend').classList.contains('is-stop'),
    typingHidden: $('typing').hidden
  };

  // 6) Barge-in over the thinking phase aborts and starts listening.
  send('Third long question');
  await wait(120);
  const beforeBarge = calls.aborts.length;
  w.EvoxaNativeEvent('stt', JSON.stringify({ state: 'bargein', wake: false }));
  await wait(250);
  const barge = {
    state: state(),
    aborts: calls.aborts.length - beforeBarge,
    micListening: $('btnVoice').classList.contains('listening'),
    typingHidden: $('typing').hidden
  };

  const out = {
    errors, thinking, stopped, late, next, notifyStop, barge,
    speech: calls.speak,
    requests: calls.httpStart.length,
    aborts: calls.aborts.length
  };

  out.ok = !errors.length &&
    thinking.state === 'THINKING' &&
    thinking.stopShown === true &&
    thinking.typingShown === true &&
    thinking.requests === 1 &&
    stopped.state === 'STANDBY' &&
    stopped.stopHidden === true &&
    stopped.typingHidden === true &&
    stopped.aborts === 1 &&
    stopped.speakCalls === 0 &&
    stopped.botDelta === 0 &&
    late.hasLate === false &&
    late.speakCalls === 0 &&
    late.state === 'STANDBY' &&
    next.state === 'STANDBY' &&
    next.requests === 2 &&
    /Second reply is here/.test(next.reply) &&
    next.stopHidden === true &&
    notifyStop.state === 'STANDBY' &&
    notifyStop.aborts === 1 &&
    notifyStop.stopHidden === true &&
    notifyStop.typingHidden === true &&
    barge.state === 'LISTENING' &&
    barge.aborts === 1 &&
    barge.micListening === true &&
    barge.typingHidden === true;

  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? 0 : 1);
});
