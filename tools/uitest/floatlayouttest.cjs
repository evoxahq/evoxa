/* Floating-layout test (3.6).
 *
 * Three layouts cycle from the header button: split -> fullscreen chat ->
 * floating Evoxa -> split. Floating detaches the stage into a fixed,
 * positioned/resizable window over a fullscreen chat; leaving the mode
 * clears the inline geometry; voice commands ("float mode", "float to the
 * left", "make yourself bigger") drive the same machinery deterministically.
 * jsdom has no layout engine, so drag/pinch gestures (which need real
 * element rects) are covered by code path inspection in avatarcheck; here
 * we prove class/style state transitions and the spoken commands.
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
  const body = w.document.body;
  const stage = w.document.getElementById('stage');
  await wait(3500);
  w.document.getElementById('onbStart').click();
  await wait(200);

  const mode = () => body.classList.contains('float-mode') ? 'float'
    : body.classList.contains('chat-full') ? 'full' : 'split';
  if (mode() !== 'split') problems.push('initial layout not split: ' + mode());

  // Header button cycles split -> full -> float -> split.
  w.document.getElementById('btnStage').click();
  await wait(150);
  if (mode() !== 'full') problems.push('after 1 click expected full, got ' + mode());
  w.document.getElementById('btnStage').click();
  await wait(150);
  if (mode() !== 'float') problems.push('after 2 clicks expected float, got ' + mode());
  if (!stage.style.left || !stage.style.top || !stage.style.width || !stage.style.height) {
    problems.push('float geometry not applied: ' + stage.getAttribute('style'));
  }
  // The status readout must not strand at her last spot: docked in float.
  const footEl = w.document.querySelector('.stage-foot');
  if (!footEl || !footEl.parentNode.classList.contains('dock-wrap') || !footEl.classList.contains('docked')) {
    problems.push('stage-foot not docked while floating');
  }
  const api = w.EvoxaAvatarAPI || {};
  if (typeof api.setFullBody !== 'function') problems.push('EvoxaAvatarAPI.setFullBody missing (full-body float framing)');
  const wFloat = parseFloat(stage.style.width);
  w.document.getElementById('btnStage').click();
  await wait(150);
  if (mode() !== 'split') problems.push('after 3 clicks expected split, got ' + mode());
  if (footEl && footEl.parentNode !== stage) problems.push('stage-foot not returned to the stage after float');
  if (stage.style.width) problems.push('float geometry not cleared on exit: ' + stage.getAttribute('style'));

  // Settings select drives the same state.
  const sel = w.document.getElementById('layoutSel');
  if (!sel) problems.push('layoutSel missing from settings');
  else {
    sel.value = 'float';
    sel.dispatchEvent(new w.Event('change', { bubbles: true }));
    await wait(150);
    if (mode() !== 'float') problems.push('settings select float failed: ' + mode());
  }

  const send = async (text) => {
    w.document.getElementById('input').value = text;
    w.document.getElementById('btnSend').click();
    await wait(700);
    const bubbles = w.document.querySelectorAll('.msg.bot .bubble');
    return (bubbles[bubbles.length - 1] || {}).textContent || '';
  };

  // Voice: back to split.
  const splitReply = await send('split view');
  if (!/Back to normal/.test(splitReply)) problems.push('split view reply: ' + splitReply);
  if (mode() !== 'split') problems.push('split view did not return to split: ' + mode());

  // Voice: enter floating mode by name.
  const floatReply = await send('float mode');
  if (!/Floating mode/.test(floatReply)) problems.push('float mode reply: ' + floatReply);
  if (mode() !== 'float') problems.push('float mode phrase failed: ' + mode());

  // Touch drag/resize (synthetic touch events over a stubbed canvas rect):
  // one finger on her zone drags via transform, release bakes left/top;
  // a second finger pinches to resize, release bakes the new size.
  if (mode() === 'float') {
    const cvs = w.document.getElementById('avatar3d');
    // jsdom has no layout: mirror the stage's own inline geometry so touch
    // points land on her body exactly like on the phone.
    cvs.getBoundingClientRect = () => {
      const l = parseFloat(stage.style.left) || 0;
      const tp = parseFloat(stage.style.top) || 0;
      const wd = parseFloat(stage.style.width) || 300;
      const ht = parseFloat(stage.style.height) || 400;
      return { left: l, top: tp, width: wd, height: ht, right: l + wd, bottom: tp + ht };
    };
    const fireTouch = (type, touches, changed) => {
      const ev = new w.Event(type, { bubbles: true, cancelable: true });
      ev.touches = touches;
      ev.changedTouches = changed || touches;
      w.document.dispatchEvent(ev);
    };
    const beforeLeft = parseFloat(stage.style.left) || 0;
    fireTouch('touchstart', [{ identifier: 11, clientX: 500, clientY: 300 }]);
    fireTouch('touchmove', [{ identifier: 11, clientX: 700, clientY: 380 }]);
    await wait(300);
    if (!/translate\(200px,80px\)/.test(stage.style.transform || '')) {
      problems.push('touch drag transform wrong: ' + stage.style.transform);
    }
    fireTouch('touchend', [], [{ identifier: 11, clientX: 700, clientY: 380 }]);
    await wait(300);
    if (stage.style.transform) problems.push('transform not cleared after drag bake: ' + stage.style.transform);
    if (!(parseFloat(stage.style.left) > beforeLeft + 100)) {
      problems.push('drag did not bake new left: ' + stage.style.left + ' (was ' + beforeLeft + ')');
    }
    // Pinch resize around the fingers: scale grows and the bake is anchored
    // at the pinch midpoint (no drift toward a corner).
    const preX = parseFloat(stage.style.left) || 0;
    const preScale = (JSON.parse(w.localStorage.getItem('evoxa.store.v1') || '{}').settings || {}).floatScale || 1;
    fireTouch('touchstart', [{ identifier: 21, clientX: 650, clientY: 300 }]);
    fireTouch('touchstart',
      [{ identifier: 21, clientX: 650, clientY: 300 }, { identifier: 22, clientX: 750, clientY: 300 }],
      [{ identifier: 22, clientX: 750, clientY: 300 }]);
    fireTouch('touchmove',
      [{ identifier: 21, clientX: 600, clientY: 300 }, { identifier: 22, clientX: 800, clientY: 300 }]);
    await wait(300);
    if (!/translate\(/.test(stage.style.transform || '')) problems.push('pinch transform missing: ' + stage.style.transform);
    fireTouch('touchend', [], [
      { identifier: 21, clientX: 600, clientY: 300 }, { identifier: 22, clientX: 800, clientY: 300 }]);
    await wait(300);
    if (stage.style.transform) problems.push('transform not cleared after pinch bake: ' + stage.style.transform);
    const savedAfterPinch = JSON.parse(w.localStorage.getItem('evoxa.store.v1') || '{}');
    const bakedScale = savedAfterPinch.settings && savedAfterPinch.settings.floatScale;
    if (!(bakedScale > 1.5)) problems.push('pinch did not bake render zoom: floatScale=' + bakedScale);
    const relPinch = bakedScale / preScale;
    const expectedX = preX + (1 - relPinch) * (700 - preX);
    const bakedX = savedAfterPinch.settings.floatX;
    if (Math.abs(bakedX - expectedX) > 3) {
      problems.push('pinch bake not anchored at fingers: x=' + bakedX + ' expected ' + Math.round(expectedX));
    }
  }

  // Persisted layout survives in localStorage.
  await wait(400);
  const saved = JSON.parse(w.localStorage.getItem('evoxa.store.v1') || '{}');
  if (!saved.settings || saved.settings.layout !== 'float') {
    problems.push('layout not persisted: ' + JSON.stringify(saved.settings && saved.settings.layout));
  }

  if (errors.length) problems.push('page errors: ' + errors.join(' | '));
  const ok = !problems.length;
  console.log(JSON.dumps ? '' : JSON.stringify({ ok, problems, finalMode: mode() }, null, 2));
  process.exit(ok ? 0 : 1);
});
