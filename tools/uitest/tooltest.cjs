const http = require('http'), fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const ROOT = path.resolve(__dirname, '../../app/assets');
// Mirrors the APK: app/src/main/assets is merged over app/assets at build time.
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.woff2': 'font/woff2' };

const store = {
  onboarded: true,
  settings: { provider: 'groq', keys: { groq: 'test-key' }, speak: false, wake: false },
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
  const dom = await JSDOM.fromURL('http://127.0.0.1:' + server.address().port + '/index.html', {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win) {
      const g = { addColorStop() {} };
      win.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
        get: (t, k) => (k === 'createRadialGradient' || k === 'createLinearGradient') ? () => g : () => {}
      });
      win.speechSynthesis = { getVoices: () => [{ name: 'Test', lang: 'en-GB' }], cancel() {}, speak() {} };
      win.SpeechSynthesisUtterance = function (t) { this.text = t; };
      win.SpeechRecognition = function () { this.start = () => {}; this.stop = () => {}; this.abort = () => {}; };
      win.webkitSpeechRecognition = win.SpeechRecognition;
      win.AudioContext = function () { return { currentTime: 0, state: 'running', destination: {}, resume() {},
        createOscillator: () => ({ connect() {}, start() {}, stop() {}, frequency: { value: 0, exponentialRampToValueAtTime() {} } }),
        createGain: () => ({ connect() {}, gain: { value: 0, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } }) }; };
      win.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} });
    }
  });
  const w = dom.window, wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(2500);

  let calls = 0;
  w.EvoxaBridge.http = function (opts) {
    calls++;
    const piece = calls === 1
      ? '<tool name="note">{"text":"buy milk"}</tool>'
      : 'Noted — I will remember to buy milk.';
    const payload = JSON.stringify({ choices: [{ delta: { content: piece } }] });
    if (opts.onLine) opts.onLine('data: ' + payload);
    return Promise.resolve({ status: 200, body: '', error: null });
  };

  w.document.getElementById('input').value = 'remember to buy milk';
  w.document.getElementById('btnSend').click();
  await wait(2200);

  const raw = w.localStorage.getItem('evoxa.store.v1');
  const saved = JSON.parse(raw || '{}');
  const out = {
    errors,
    httpCalls: calls,
    msgs: w.document.querySelectorAll('#messages .msg').length,
    lastBubble: (w.document.querySelector('.msg.bot .bubble') || {}).textContent,
    toolChip: (w.document.querySelector('.tool-chip') || {}).textContent,
    notes: saved.notes,
    state: w.document.getElementById('stateText').textContent,
    leakedToolTag: /<tool/i.test((w.document.querySelector('.msg.bot .bubble') || {}).textContent || '')
  };
  console.log(JSON.stringify(out, null, 2));
  process.exit(errors.length || calls !== 2 || !saved.notes || !saved.notes.length ? 1 : 0);
});
