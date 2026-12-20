/* Voice/mouth synchronisation test (4.6.3).
 *
 * When she replies, the text appears first and the TTS engine warms up for a
 * moment. Her lip-sync timeline must NOT start with the text: the fake
 * avatar below records every speak() call, and the native TTS mock fires
 * 'queued' immediately but 'start' only after a delay. Assertions:
 *   - after the voice request (and before 'start'), the avatar was told
 *     nothing (no mouth movement ahead of the audio),
 *   - after 'start', the avatar speaks the exact queued reply text,
 *   - a 'stopped' event drops the queue so late starts animate nothing.
 */
const http = require('http'), fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '../../app/assets');
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.woff2': 'font/woff2' };

const store = {
  onboarded: true,
  settings: { provider: 'auto', keys: {}, models: {}, speak: true, wake: false, sound: false, haptics: false },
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
  if (/vrm_viewer\//.test(p)) {
    // Keep the fake EvoxaAvatar: the real viewer would overwrite it (and needs
    // WebGL anyway).
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    res.end('');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'text/plain' });
  fs.createReadStream(f).pipe(res);
});

const errors = [];
const problems = [];
server.listen(0, '127.0.0.1', async () => {
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push('jsdom: ' + e.message));
  vc.on('error', (...a) => errors.push('error: ' + a.join(' ')));
  const calls = { avatarSpeak: [], nativeSpeak: [], startAt: 0 };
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
      // jsdom reports hardwareConcurrency 0, which would select the low-power
      // orb fallback instead of the 3D avatar.
      try { Object.defineProperty(win.navigator, 'hardwareConcurrency', { value: 8, configurable: true }); } catch (e) { }
      // Fake 3D avatar: records speak(); every other call is a no-op.
      win.EvoxaAvatar = function () {
        this.init = () => true;
        this.onReady = null;
        this.onFallback = null;
        this.speak = (text) => calls.avatarSpeak.push({ text, at: Date.now() });
        this.setState = () => {}; this.stopSpeak = () => {}; this.setEmotion = () => {};
        this.setAccent = () => {}; this.lookAt = () => {}; this.audioFrame = () => {};
        this.gesture = () => {}; this.doAction = () => {}; this.setAuto = () => {};
        this.setFullBody = () => {}; this.resize = () => {};
        this.orbitBy = () => {}; this.zoomBy = () => {}; this.resetCamera = () => {};
        this.frameFractions = () => ({ feet: 0.95, hips: 0.51 });
      };
      win.EvoxaNative = {
        ping: () => 'pong',
        listen: () => {}, stopListening: () => {},
        speak: (text) => {
          calls.nativeSpeak.push(text);
          setTimeout(() => win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'queued', chars: text.length })), 5);
          // Deliberate warm-up delay: the voice starts well after the text.
          setTimeout(() => {
            calls.startAt = Date.now();
            win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'start' }));
          }, 500);
          setTimeout(() => win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'done' })), 1400);
        },
        stopSpeaking: () => win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'stopped' })),
        wake: () => {}, pauseWake: () => {}, configureTts: () => {},
        voices: () => '[]',
        voiceStatus: () => JSON.stringify({ native: true, recognition: true, mic: true, tts: true, speaking: false, systemStt: false }),
        setSystemStt: () => {}, setContinuous: () => {}, setBargeIn: () => {}, setBusy: () => {},
        voiceLog: () => '', copyText: () => '{}', requestMic: () => 'granted',
        deviceInfo: () => JSON.stringify({ model: 'Test Phone', android: '14', battery: 80, network: 'wifi', volume: 50 }),
        keepAwake: () => {}, vibrate: () => {},
        httpStart: (id, url, method, headers, body) => {
          setTimeout(() => {
            win.EvoxaNativeEvent('httpLine', JSON.stringify({ id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Hello from the brain.' } }] }) }));
            win.EvoxaNativeEvent('httpLine', JSON.stringify({ id, line: 'data: [DONE]' }));
            win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
          }, 10);
          return true;
        },
        httpAbort: (id) => win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, error: 'aborted' }))
      };
    }
  });
  const w = dom.window;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const waitFor = async (cond, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (cond()) return true;
      await wait(25);
    }
    return cond();
  };
  await wait(2500);

  w.document.getElementById('input').value = 'say hello';
  w.document.getElementById('btnSend').click();

  // The voice must be requested, but the mouth must stay shut while the
  // engine warms up (no avatar.speak before the tts 'start' event).
  if (!await waitFor(() => calls.nativeSpeak.length > 0, 4000)) problems.push('native speak never requested');
  if (calls.avatarSpeak.length) problems.push('mouth started before the voice (avatar.speak called at text time)');

  if (!await waitFor(() => calls.avatarSpeak.length > 0, 4000)) problems.push('mouth never started after tts start');
  else {
    const first = calls.avatarSpeak[0];
    if (!/Hello from the brain/.test(first.text)) problems.push('mouth text differs from reply: ' + first.text);
    if (!(first.at >= calls.startAt)) problems.push('mouth started before the tts start event');
  }

  // A stopped utterance drops the queue: a late 'start' must animate nothing.
  const spokenBefore = calls.avatarSpeak.length;
  w.EvoxaNativeEvent('tts', JSON.stringify({ state: 'start' }));
  await wait(150);
  if (calls.avatarSpeak.length !== spokenBefore) problems.push('late start after stop still animated the mouth');

  if (errors.length) problems.push('page errors: ' + errors.join(' | '));
  const ok = !problems.length;
  console.log(JSON.stringify({ ok, problems, avatarSpeak: calls.avatarSpeak.map(s => s.text) }, null, 2));
  process.exit(ok ? 0 : 1);
});
