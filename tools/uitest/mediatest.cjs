/* Linked-media understanding test (3.9.1).
 *
 * Sending an image/GIF link must make Evoxa FETCH and VIEW it (vision round
 * with the media attached) and reply about it — never launch the browser.
 * Explicitly saying "open … in my browser" must still open the browser.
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
  settings: { provider: 'groq', keys: { groq: 'test-key', gemini: 'test-gemini-key' }, speak: false, wake: false },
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
  await wait(3000);

  const FAKE_GIF_B64 = Buffer.from('GIF89aFAKE').toString('base64');
  w.fetch = function () {
    return Promise.resolve({
      ok: true,
      blob: () => Promise.resolve(new w.Blob(['GIF89aFAKE'], { type: 'image/gif' }))
    });
  };

  const capCalls = [];
  w.EvoxaBridge.capability = function (tool, args) {
    capCalls.push({ tool, args: args || {} });
    return { ok: true, status: 'success', message: 'Opened ' + (args && args.url) + ' in browser.' };
  };

  const httpBodies = [];
  w.EvoxaBridge.http = function (opts) {
    httpBodies.push({ url: String(opts.url || ''), body: String(opts.body || '') });
    const payload = JSON.stringify({ candidates: [{ content: { parts: [{ text: 'A cat dances across the screen.' }] } }] });
    if (opts.onLine) opts.onLine('data: ' + payload);
    return Promise.resolve({ status: 200, body: '', error: null });
  };

  const send = async (text) => {
    w.document.getElementById('input').value = text;
    w.document.getElementById('btnSend').click();
    await wait(1800);
    const bubbles = w.document.querySelectorAll('.msg.bot .bubble');
    return (bubbles[bubbles.length - 1] || {}).textContent || '';
  };

  // 1) GIF link: watch + reply, never browser.
  const reply = await send('look at this https://media.site.test/dance.gif');
  if (!/cat dances/.test(reply)) problems.push('gif reply wrong: ' + reply);
  if (capCalls.some(c => c.tool === 'browser_open_url')) problems.push('browser was opened for a gif link');
  const visionBody = httpBodies.map(h => h.body).join('\n');
  if (!visionBody.includes('inline_data') || !visionBody.includes(FAKE_GIF_B64.slice(0, 10))) {
    problems.push('gif bytes not attached to vision round');
  }

  // 2) Explicit open still opens the browser.
  const openReply = await send('open https://example.com/story in my browser');
  if (!capCalls.some(c => c.tool === 'browser_open_url')) problems.push('explicit open did not call browser_open_url');
  if (!/Opened https:\/\/example\.com\/story/.test(openReply)) problems.push('explicit open reply wrong: ' + openReply);

  if (errors.length) problems.push('page errors: ' + errors.join(' | '));
  const ok = !problems.length;
  console.log(JSON.stringify({ ok, problems, capTools: capCalls.map(c => c.tool) }, null, 2));
  process.exit(ok ? 0 : 1);
});
