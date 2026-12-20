/* Link-preview test (3.9).
 *
 * User links and brain links in FINISHED bubbles become previews: website
 * OpenGraph cards (fetched via the bridge HTTP layer, cached), direct
 * image/GIF media (GIFs animate as plain <img>), direct video files as
 * looping players, YouTube as thumbnail cards. Streaming paints must not
 * attach previews early; the final paint does.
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

  // Classify sanity (pure function, no DOM needed).
  const PV = w.EvoxaPreviews;
  if (!PV || typeof PV.classify !== 'function' || typeof PV.enhance !== 'function') {
    problems.push('EvoxaPreviews API missing');
  } else {
    const cases = [
      ['https://x.com/a.gif', 'gif'], ['https://x.com/a.JPG?x=1', 'image'],
      ['https://x.com/a.mp4', 'video'], ['https://www.youtube.com/watch?v=abc123XYZ9', 'youtube'],
      ['https://example.com/story', 'web']
    ];
    cases.forEach(function (c) {
      const got = PV.classify(c[0]);
      if (!got || got.kind !== c[1]) problems.push('classify ' + c[0] + ' -> ' + (got && got.kind) + ' want ' + c[1]);
    });
  }

  // Linked GIFs are watched via a vision round (3.9.1): fetch returns a blob.
  w.fetch = function () {
    return Promise.resolve({
      ok: true,
      blob: () => Promise.resolve(new w.Blob(['GIF89aFAKE'], { type: 'image/gif' }))
    });
  };

  const httpCalls = [];
  w.EvoxaBridge.http = function (opts) {
    const url = String(opts.url || '');
    httpCalls.push(url);
    if (/generativelanguage/.test(url)) {
      const piece = 'See https://example.com/story plus https://cdn.site.test/clip.mp4 and https://img.site.test/photo.jpg now';
      const payload = JSON.stringify({ candidates: [{ content: { parts: [{ text: piece }] } }] });
      if (opts.onLine) opts.onLine('data: ' + payload);
      return Promise.resolve({ status: 200, body: '', error: null });
    }
    if (/api\.groq\.com|openai/.test(url)) {
      const piece = 'See https://example.com/story plus https://cdn.site.test/clip.mp4 and https://img.site.test/photo.jpg now';
      const payload = JSON.stringify({ choices: [{ delta: { content: piece } }] });
      if (opts.onLine) opts.onLine('data: ' + payload);
      return Promise.resolve({ status: 200, body: '', error: null });
    }
    // Page fetch for OpenGraph.
    const html = '<html><head><title>Fallback Title</title>'
      + '<meta property="og:title" content="Example Story Title">'
      + '<meta property="og:description" content="A story about examples.">'
      + '<meta property="og:image" content="https://example.com/og.jpg">'
      + '</head><body>hi</body></html>';
    return Promise.resolve({ status: 200, body: html, error: null });
  };

  const send = async (text) => {
    w.document.getElementById('input').value = text;
    w.document.getElementById('btnSend').click();
    await wait(1800);
  };
  await send('look at https://example.com/story and https://media.site.test/dance.gif please');

  const lastUser = w.document.querySelectorAll('.msg.user .bubble');
  const ub = lastUser[lastUser.length - 1];
  if (!ub) problems.push('no user bubble');
  else {
    const card = ub.querySelector('.link-card .lc-title');
    if (!card || card.textContent !== 'Example Story Title') {
      problems.push('user website card wrong: ' + (card && card.textContent));
    }
    const gif = ub.querySelector('img.link-media');
    if (!gif || gif.getAttribute('src') !== 'https://media.site.test/dance.gif') {
      problems.push('user gif preview wrong: ' + (gif && gif.getAttribute('src')));
    }
  }

  const bots = w.document.querySelectorAll('.msg.bot .bubble');
  const bb = bots[bots.length - 1];
  if (!bb) problems.push('no bot bubble');
  else {
    const card = bb.querySelector('.link-card .lc-title');
    if (!card || card.textContent !== 'Example Story Title') {
      problems.push('bot website card wrong: ' + (card && card.textContent));
    }
    const vid = bb.querySelector('video.link-media');
    if (!vid || vid.getAttribute('src') !== 'https://cdn.site.test/clip.mp4') {
      problems.push('bot video preview wrong: ' + (vid && vid.getAttribute('src')));
    }
    const imgs = Array.prototype.slice.call(bb.querySelectorAll('img.link-media'))
      .map((i) => i.getAttribute('src'));
    if (imgs.indexOf('https://img.site.test/photo.jpg') < 0) {
      problems.push('bot image preview missing: ' + imgs.join(','));
    }
  }

  if (errors.length) problems.push('page errors: ' + errors.join(' | '));
  const ok = !problems.length;
  console.log(JSON.stringify({ ok, problems, httpCalls: httpCalls.length }, null, 2));
  process.exit(ok ? 0 : 1);
});
