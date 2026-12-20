/* Relationship engine test (4.1).
 *
 * Affinity starts at the seeded value, grows when the user shows affection
 * (compliment/love), is persisted, and renders in the Relationship card.
 * Mature mode is DOB-gated: under-18 cannot enable it, 18+ can. Reset
 * returns closeness to the starting value.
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
    provider: 'auto', keys: {}, models: {}, speak: false, wake: false,
    affinity: 20, interactions: 5, firstSeen: Date.now() - 2 * 86400000, lastSeen: 0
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

  // Relationship card rendered from seeded settings.
  const lv = w.document.getElementById('relLevel');
  if (!lv || !/Friendly/.test(lv.textContent)) problems.push('relLevel wrong: ' + (lv && lv.textContent));
  const fill = w.document.getElementById('relFill');
  if (!fill || fill.style.width !== '20%') problems.push('relFill wrong: ' + (fill && fill.style.width));

  // Affectionate message grows affinity + interactions (persisted).
  w.document.getElementById('input').value = 'I love you, you are the best';
  w.document.getElementById('btnSend').click();
  await wait(2200);
  const saved1 = JSON.parse(w.localStorage.getItem('evoxa.store.v1') || '{}');
  const aff1 = saved1.settings && saved1.settings.affinity;
  if (!(aff1 > 20)) problems.push('affinity did not grow on compliment: ' + aff1);
  if (!(saved1.settings && saved1.settings.interactions >= 6)) {
    problems.push('interactions not counted: ' + (saved1.settings && saved1.settings.interactions));
  }

  // Under-18 DOB cannot enable mature mode.
  const dob = w.document.getElementById('dobInput');
  const sw = w.document.getElementById('swMature');
  dob.value = '2015-06-01';
  w.document.getElementById('btnDob').click();
  await wait(200);
  sw.click();
  await wait(200);
  if (sw.getAttribute('aria-checked') !== 'false') problems.push('under-18 enabled mature mode');

  // Adult DOB can.
  dob.value = '1995-06-01';
  w.document.getElementById('btnDob').click();
  await wait(200);
  sw.click();
  await wait(300);
  if (sw.getAttribute('aria-checked') !== 'true') problems.push('adult DOB did not enable mature mode');
  const saved2 = JSON.parse(w.localStorage.getItem('evoxa.store.v1') || '{}');
  if (!saved2.settings || saved2.settings.matureMode !== true) problems.push('matureMode not persisted after adult enable');

  // Reset returns to starting closeness.
  w.document.getElementById('btnRelReset').click();
  await wait(400);
  const saved3 = JSON.parse(w.localStorage.getItem('evoxa.store.v1') || '{}');
  if (!saved3.settings || saved3.settings.affinity !== 12) {
    problems.push('reset affinity wrong: ' + (saved3.settings && saved3.settings.affinity));
  }

  if (errors.length) problems.push('page errors: ' + errors.join(' | '));
  const ok = !problems.length;
  console.log(JSON.stringify({ ok, problems, affinityAfterCompliment: aff1 }, null, 2));
  process.exit(ok ? 0 : 1);
});
