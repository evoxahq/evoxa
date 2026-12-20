/* No-actions test (4.4).
 *
 * All performed actions were removed: deterministic phrase→performance
 * mapping is gone, so "dance"/"sleep"/"kiss" must NOT produce the old canned
 * performance replies ("Dancing for you", "rest my eyes", "just for you").
 * Replies still arrive as clean spoken text with no leaked tags.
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

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  let f = null;
  for (const r of ROOTS) {
    const c = path.join(r, p);
    if (c.startsWith(r) && fs.existsSync(c)) { f = c; break; }
  }
  if (!f) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'text/plain' });
  fs.createReadStream(f).pipe(res);
});

const errors = [];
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
  const w = dom.window;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(3500);
  w.document.getElementById('onbStart').click();
  await wait(200);

  const send = async (text) => {
    w.document.getElementById('input').value = text;
    w.document.getElementById('btnSend').click();
    await wait(700);
    const bubbles = w.document.querySelectorAll('.msg.bot .bubble');
    return (bubbles[bubbles.length - 1] || {}).textContent || '';
  };

  const results = {};
  results.dance = await send('dance');
  results.sleep = await send('go to sleep');
  results.kiss = await send('blow me a kiss');
  results.wave = await send('wave');
  results.stop = await send('stop dancing');

  const forbiddenClaims = /dancing for you|rest my eyes|just for you|here is a kiss|i (will|am) (dancing|sleeping|resting)/i;
  const bad = [];
  for (const k of Object.keys(results)) {
    if (!results[k] || !results[k].trim()) bad.push(k + ': empty reply');
    if (forbiddenClaims.test(results[k])) bad.push(k + ' still claims a removed performance: ' + JSON.stringify(results[k]));
    if (/\[ACTION|<\/?tool/i.test(results[k])) bad.push(k + ' leaked a tag: ' + JSON.stringify(results[k]));
  }

  const ok = !errors.length && !bad.length;
  console.log(JSON.stringify({ ok, errors, results, bad }, null, 2));
  process.exit(ok ? 0 : 1);
});
