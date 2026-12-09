const http = require('http'), fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const ROOT = path.resolve(__dirname, '../../app/assets');
// Mirrors the APK: app/src/main/assets is merged over app/assets at build time.
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.woff2': 'font/woff2' };

const store = {
  onboarded: true,
  settings: { provider: 'auto', keys: {}, models: {}, speak: false, wake: false },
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

function sse(text) {
  return 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\ndata: [DONE]\n\n';
}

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

  const requests = [];
  w.EvoxaBridge.http = function (opts) {
    requests.push({ url: opts.url, headers: opts.headers || {}, body: opts.body || null });
    if (/pollinations/.test(opts.url)) {
      if (opts.onLine) opts.onLine('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Hello from the built-in brain.' } }] }) + '\n\n');
      return Promise.resolve({ status: 200, body: '' });
    }
    if (/groq/.test(opts.url)) {
      if (opts.onLine) opts.onLine('data: ' + JSON.stringify({ choices: [{ delta: { content: 'EVOXA ONLINE' } }] }) + '\n\n');
      return Promise.resolve({ status: 200, body: '' });
    }
    return Promise.resolve({ status: 500, body: 'unexpected' });
  };

  // 1) No keys at all: AUTO should use the keyless built-in provider.
  w.document.getElementById('input').value = 'Explain photosynthesis in one sentence.';
  w.document.getElementById('btnSend').click();
  await wait(1200);

  const bubble = (w.document.querySelector('.msg.bot .bubble') || {}).textContent || '';
  const tag = (w.document.querySelector('.msg.bot .msg-model') || {}).textContent || '';
  const builtinReq = requests.find(r => /pollinations/.test(r.url));

  // 2) Groq GPT-OSS test request must avoid the reasoning-empty bug.
  const settings = JSON.parse(w.localStorage.getItem('evoxa.store.v1')).settings;
  settings.keys.groq = 'gsk_test';
  settings.models.groq = 'openai/gpt-oss-120b';
  const test = await w.EvoxaAI.test('groq', settings);
  const groqReq = requests.find(r => /api\.groq\.com/.test(r.url));
  const groqBody = groqReq ? JSON.parse(groqReq.body) : {};

  const out = {
    errors,
    bubble,
    tag,
    builtin: {
      url: builtinReq && builtinReq.url,
      hasAuth: !!(builtinReq && builtinReq.headers.Authorization),
      model: builtinReq && JSON.parse(builtinReq.body).model
    },
    groq: {
      testOk: test.ok,
      testText: test.text,
      maxCompletionTokens: groqBody.max_completion_tokens,
      reasoningEffort: groqBody.reasoning_effort,
      includeReasoning: groqBody.include_reasoning,
      usesOldMaxTokens: Object.prototype.hasOwnProperty.call(groqBody, 'max_tokens')
    }
  };
  console.log(JSON.stringify(out, null, 2));

  const ok = !errors.length &&
    /Hello from the built-in brain/.test(bubble) &&
    /Built-in/.test(tag) &&
    builtinReq && /pollinations/.test(builtinReq.url) && !builtinReq.headers.Authorization &&
    test.ok && groqBody.max_completion_tokens === 256 &&
    groqBody.reasoning_effort === 'low' &&
    groqBody.include_reasoning === false &&
    !Object.prototype.hasOwnProperty.call(groqBody, 'max_tokens');
  process.exit(ok ? 0 : 1);
});
