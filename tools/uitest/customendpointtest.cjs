/* Custom OpenAI-compatible endpoints test (4.2).
 *
 * A user-configured endpoint appears in Routing, is excluded from the
 * standard provider cards, receives chat requests at
 * {baseUrl}/chat/completions with its configured model, and can be added
 * (up to 5) from Brain settings.
 */
const http = require('http'), fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '../../app/assets');
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript',
  '.woff2': 'font/woff2', '.vrm': 'application/octet-stream', '.glb': 'model/gltf-binary'
};

const store = {
  onboarded: true,
  settings: {
    provider: 'custom0', keys: {}, models: {}, speak: false, wake: false,
    customProviders: [
      { label: 'My Server', baseUrl: 'http://192.168.1.50:11434/v1', key: '', model: 'my-model', vision: false }
    ]
  },
  messages: [], facts: [], notes: [], tasks: []
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  let f = null;
  for (const r of ROOTS) {
    const c = path.join(r, p);
    if (c.startsWith(r) && fs.existsSync(c)) { f = c; break; }
  }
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

const errors = [];
const problems = [];
server.listen(0, '127.0.0.1', async () => {
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push('jsdom: ' + e.message));
  vc.on('error', (...a) => errors.push('error: ' + a.join(' ')));
  const dom = await JSDOM.fromURL('http://127.0.0.1:' + server.address().port + '/index.html', {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win) {
      const g = { addColorStop() {} };
      win.HTMLCanvasElement.prototype.getContext = () =>
        new Proxy({}, { get: (t, k) => (k === 'createRadialGradient' || k === 'createLinearGradient') ? () => g : () => {} });
      win.speechSynthesis = { getVoices: () => [{ name: 'Test', lang: 'en-GB' }], cancel() {}, speak() {} };
      win.SpeechSynthesisUtterance = function (t) { this.text = t; };
      win.SpeechRecognition = function () { this.start = () => {}; this.stop = () => {}; this.abort = () => {}; };
      win.webkitSpeechRecognition = win.SpeechRecognition;
      win.AudioContext = function () {
        return {
          currentTime: 0, state: 'running', destination: {}, resume() {},
          createOscillator: () => ({ connect() {}, start() {}, stop() {}, frequency: { value: 0, exponentialRampToValueAtTime() {} } }),
          createGain: () => ({ connect() {}, gain: { value: 0, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } })
        };
      };
      win.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} });
    }
  });
  const w = dom.window, wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(3500);

  // Routing includes the custom endpoint; provider cards stay the standard 7.
  const routing = w.document.getElementById('routing');
  const optValues = routing ? Array.from(routing.options).map(o => o.value) : [];
  if (optValues.indexOf('custom0') < 0) problems.push('routing missing custom0: ' + optValues.join(','));
  const cards = w.document.querySelectorAll('#providerList .provider').length;
  if (cards !== 7) problems.push('standard provider cards = ' + cards + ' (custom must be excluded)');
  const urlInput = w.document.querySelector('.ep-url');
  if (!urlInput || urlInput.value !== 'http://192.168.1.50:11434/v1') {
    problems.push('custom base URL input wrong: ' + (urlInput && urlInput.value));
  }

  // Chat goes to the custom server with its model.
  const seen = [];
  w.EvoxaBridge.http = function (opts) {
    seen.push({ url: String(opts.url || ''), body: String(opts.body || '') });
    const payload = JSON.stringify({ choices: [{ delta: { content: 'Hello from my server.' } }] });
    if (opts.onLine) opts.onLine('data: ' + payload);
    return Promise.resolve({ status: 200, body: '', error: null });
  };
  w.document.getElementById('input').value = 'hi there';
  w.document.getElementById('btnSend').click();
  await wait(1800);
  const bots = w.document.querySelectorAll('.msg.bot .bubble');
  const last = (bots[bots.length - 1] || {}).textContent || '';
  if (!/Hello from my server/.test(last)) problems.push('custom reply wrong: ' + last);
  const hit = seen.find(s => s.url === 'http://192.168.1.50:11434/v1/chat/completions');
  if (!hit) problems.push('custom endpoint URL not called: ' + seen.map(s => s.url).join(' | '));
  else if (!hit.body.includes('"my-model"')) problems.push('custom model not sent: ' + hit.body.slice(0, 120));

  // Add endpoint persists a second slot.
  w.document.getElementById('btnAddCustom').click();
  await wait(500);
  const saved = JSON.parse(w.localStorage.getItem('evoxa.store.v1') || '{}');
  const eps = saved.settings && saved.settings.customProviders;
  if (!eps || eps.length !== 2) problems.push('second endpoint not persisted: ' + JSON.stringify(eps));

  if (errors.length) problems.push('page errors: ' + errors.join(' | '));
  const ok = !problems.length;
  console.log(JSON.stringify({ ok, problems }, null, 2));
  process.exit(ok ? 0 : 1);
});
