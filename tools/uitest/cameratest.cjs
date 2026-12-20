/* Free-camera + xAI brain test (3.1).
 *
 * 1) Unit-level: the viewer's orbit/zoom/reset math and spoken camera
 *    actions move a fake camera around the avatar correctly.
 * 2) App-level (jsdom): "show me your back" / "zoom in" / "reset the camera"
 *    answer instantly offline with clean text, EvoxaAvatarAPI exposes the
 *    camera controls to native, and the brain router includes xAI Grok
 *    (auto fallback chain + explicit routing) with its default model.
 */
const fs = require('fs'), path = require('path'), vm = require('vm');
const http = require('http');
const { JSDOM, VirtualConsole } = require('jsdom');

const repo = path.resolve(__dirname, '../..');
const problems = [];

// ------------------------------------------------------------- viewer math
(function () {
  const src = fs.readFileSync(path.join(repo, 'app/src/main/assets/vrm_viewer/evoxa-vrm.js'), 'utf8');
  const sandbox = { window: {}, console };
  sandbox.window.THREE = {};
  sandbox.window.THREE_VRM = {};
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'evoxa-vrm.js' });
  const Avatar = sandbox.window.EvoxaAvatar;
  if (!Avatar) { problems.push('EvoxaAvatar not exported'); return; }
  const av = new Avatar({});
  av._shotDist = 2; av._shotCY = 1.2; av._shotScale = 1;
  av.camera = {
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    target: null,
    lookAt(x, y, z) { this.target = [x, y, z]; }
  };
  av._applyCamera();
  if (Math.abs(av.camera.position.z - 2) > 1e-9) problems.push('default camera not at front dist: ' + av.camera.position.z);
  if (av._camIsFree()) problems.push('camera claims to be free at defaults');

  av.orbitBy(100, 0, 200, 200); // drag right, grab-style: yaw goes negative
  if (!(av._camYawT < -1.7)) problems.push('orbitBy did not yaw: ' + av._camYawT);
  av._camYaw = av._camYawT; av._camPitch = av._camPitchT; av._camScale = av._camScaleT;
  av._applyCamera();
  if (!(av.camera.position.z < 0)) problems.push('camera did not orbit behind: z=' + av.camera.position.z);
  if (!av._camIsFree()) problems.push('_camIsFree false after orbit');

  av.zoomBy(0.5);
  if (Math.abs(av._camScaleT - 0.5) > 1e-9) problems.push('zoomBy scale wrong: ' + av._camScaleT);
  av.zoomBy(0.01);
  if (av._camScaleT < 0.45) problems.push('zoomBy not clamped at 0.45: ' + av._camScaleT);

  av.resetCamera();
  if (av._camYawT !== 0 || av._camPitchT !== 0 || av._camScaleT !== 1) problems.push('resetCamera did not restore defaults');

  av.orbitBy(-100, 0, 100, 100);
  if (Math.abs(Math.abs(av._camYawT) - Math.PI) > 1e-9) problems.push('orbit yaw wrong: ' + av._camYawT);
  av.zoomBy(0.78);
  if (!(av._camScaleT < 1)) problems.push('zoomBy did not zoom: ' + av._camScaleT);
  av.resetCamera();
  if (av._camYawT !== 0 || av._camScaleT !== 1) problems.push('reset_camera action wrong');
})();

// ------------------------------------------- full-body framing (float mode)
(function () {
  const src = fs.readFileSync(path.join(repo, 'app/src/main/assets/vrm_viewer/evoxa-vrm.js'), 'utf8');
  const sandbox = { window: {}, console, performance: { now: () => Date.now() } };
  sandbox.window.THREE = {
    LoopRepeat: 1, LoopOnce: 2,
    Vector3: function (x, y, z) { this.x = x; this.y = y; this.z = z; }
  };
  sandbox.window.THREE_VRM = {};
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'evoxa-vrm.js' });
  const Avatar = sandbox.window.EvoxaAvatar;
  if (!Avatar) { problems.push('EvoxaAvatar missing (full-body test)'); return; }
  const av = new Avatar({});
  av.camera = {
    aspect: 0.7, fov: 28,
    position: { set() { } }, lookAt() { }, updateProjectionMatrix() { }
  };
  av._frameShot();
  const bustCY = av._shotCY, bustD = av._shotDist;
  av.setFullBody(true);
  av._frameShot();
  if (!(av._shotCY < bustCY - 0.3)) problems.push('full-body framing did not lower the centre: bust=' + bustCY + ' full=' + av._shotCY);
  if (!(av._shotDist > bustD)) problems.push('full-body framing did not widen distance: bust=' + bustD + ' full=' + av._shotDist);
  var fracs = av.frameFractions();
  if (!(fracs.feet > 0.7 && fracs.feet < 1.05)) problems.push('feet fraction implausible: ' + fracs.feet);
  if (!(fracs.hips > 0.3 && fracs.hips < 0.7)) problems.push('hips fraction implausible: ' + fracs.hips);
  // Render zoom (floating resize): dolly in, floored at the height fit.
  av.setRenderZoom(2);
  av._frameShot();
  const zoomD = av._shotDist;
  av.setRenderZoom(1);
  av._frameShot();
  if (!(zoomD < av._shotDist)) problems.push('render zoom 2 did not dolly in: ' + zoomD + ' vs ' + av._shotDist);
  if (av._renderZoom !== 1) problems.push('render zoom not resettable');
  av.setFullBody(false);
  av._frameShot();
  if (Math.abs(av._shotCY - bustCY) > 0.01) problems.push('bust framing not restored after setFullBody(false): ' + av._shotCY + ' vs ' + bustCY);
  if (typeof av.setFullBody !== 'function') problems.push('setFullBody API missing');
})();

// ------------------------------------------- morph fallback driver (new model)
(function () {
  const src = fs.readFileSync(path.join(repo, 'app/src/main/assets/vrm_viewer/evoxa-vrm.js'), 'utf8');
  const sandbox = { window: {}, console, performance: { now: () => Date.now() } };
  sandbox.window.THREE = { LoopRepeat: 1, LoopOnce: 2, Vector3: function (x, y, z) { this.x = x; this.y = y; this.z = z; } };
  sandbox.window.THREE_VRM = {};
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'evoxa-vrm.js' });
  const Avatar = sandbox.window.EvoxaAvatar;
  if (!Avatar) { problems.push('EvoxaAvatar missing (morph driver test)'); return; }
  const av = new Avatar({});
  const infl = new Array(40).fill(0);
  const dict = {
    'Face.M_F00_000_00_Fcl_MTH_A': 3, 'Face.M_F00_000_00_Fcl_MTH_I': 4,
    'Face.M_F00_000_00_Fcl_EYE_Close': 7, 'Face.M_F00_000_00_Fcl_ALL_Joy': 9,
    'Face.M_F00_000_00_Fcl_MTH_Close': 12
  };
  const faceMesh = { isMesh: true, morphTargetDictionary: dict, morphTargetInfluences: infl };
  av.vrm = {
    expressionManager: { getExpression: () => undefined, setValue() { problems.push('native setValue used despite missing presets'); } },
    scene: { traverse(fn) { fn(faceMesh); } }
  };
  av._buildMorphDriver();
  if (av._exprOk) problems.push('morph driver should be in fallback mode');
  av._setExpr('aa', 0.7);
  if (Math.abs(infl[3] - 0.7) > 0.001) problems.push('viseme aa morph not driven: ' + infl[3]);
  av._setExpr('blink', 1);
  if (infl[7] !== 1) problems.push('blink morph not driven: ' + infl[7]);
  av._setExpr('happy', 0.5);
  if (Math.abs(infl[9] - 0.5) > 0.001) problems.push('happy morph not driven: ' + infl[9]);
  av._setExpr('close', 1);
  if (infl[12] !== 1) problems.push('close morph not driven: ' + infl[12]);
  // Frozen face (4.6.1): every morph back to zero, every frame.
  av._freezeFace();
  if (infl[3] !== 0 || infl[12] !== 0 || infl[7] !== 0) problems.push('freezeFace did not zero mouth/blink morphs');
})();

// ------------------------------------------- speaking motion + lip-sync
(function () {
  const src = fs.readFileSync(path.join(repo, 'app/src/main/assets/vrm_viewer/evoxa-vrm.js'), 'utf8');
  const runner = new Function('window', 'console', 'performance', src);
  const win = {};
  win.THREE = { LoopRepeat: 1, LoopOnce: 2, Vector3: function (x, y, z) { this.x = x; this.y = y; this.z = z; } };
  win.THREE_VRM = {};
  runner(win, console, { now: () => Date.now() });
  const Avatar = win.EvoxaAvatar;
  if (!Avatar) { problems.push('EvoxaAvatar missing (speaking test)'); return; }
  const nodes = {};
  const mk = () => ({ rotation: { x: 0, y: 0, z: 0 }, position: { x: 0, y: 0, z: 0 } });
  const infl = new Array(64).fill(0);
  const dict = {
    'Face.M_F00_000_00_Fcl_MTH_A': 3, 'Face.M_F00_000_00_Fcl_MTH_I': 4,
    'Face.M_F00_000_00_Fcl_MTH_Close': 12
  };
  const faceMesh = { isMesh: true, morphTargetDictionary: dict, morphTargetInfluences: infl };
  const av = new Avatar({});
  av.vrm = {
    humanoid: { getNormalizedBoneNode: (n) => nodes[n] || (nodes[n] = mk()), humanBones: null },
    expressionManager: { getExpression: () => undefined, setValue() { } },
    scene: {
      position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, set() { } },
      traverse(fn) { fn(faceMesh); }
    }
  };
  av._buildMorphDriver();
  av.speak('Hello there, this is a test of my speaking motion.');
  if (!av._timeline || !av._timeline.tokens.length) problems.push('speak did not build a timeline');
  av._t = 10;
  let maxOpen = 0;
  let minClose = 1;
  let maxHead = 0;
  // The timeline is wall-clock based (as on the phone): sample it over real
  // time, reading the mouth state the controller keeps.
  const spin = (ms) => { const end = Date.now() + ms; while (Date.now() < end) { } };
  const t0 = Date.now();
  while (Date.now() - t0 < 2600) {
    av._t += 0.033;
    av._bone('head').rotation.x = 0;
    av._bone('chest').rotation.x = 0;
    av._speakFace(0.033, av._t);
    av._speakMotion(0.033, av._t);
    maxOpen = Math.max(maxOpen,
      av._mouth.aa || 0, av._mouth.ih || 0, av._mouth.ou || 0, av._mouth.ee || 0, av._mouth.oh || 0);
    minClose = Math.min(minClose, av._mouth.aa || 0, av._mouth.ih || 0,
      av._mouth.ou || 0, av._mouth.ee || 0, av._mouth.oh || 0);
    maxHead = Math.max(maxHead, Math.abs(av._bone('head').rotation.x));
    spin(16);
  }
  if (!(maxOpen > 0.15)) problems.push('lip-sync never opened the mouth: ' + maxOpen);
  if (!(minClose < 0.05)) problems.push('mouth never closed between syllables: ' + minClose);
  if (!(maxHead > 0.005)) problems.push('stress nods never moved the head: ' + maxHead);
  if (maxHead > 0.12) problems.push('stress nods too large (robotic): ' + maxHead);
  av.stopSpeak();
  for (let i = 0; i < 60; i++) av._speakFace(0.033, av._t + i * 0.033);
  const left = Math.max(av._mouth.aa || 0, av._mouth.ih || 0, av._mouth.ou || 0, av._mouth.ee || 0, av._mouth.oh || 0);
  if (left > 0.03) problems.push('mouth did not close after stopSpeak: ' + left);

  // Audio-driven path (real TTS waveform from the native analyser): loud
  // frames open the mouth strongly, silent frames close it again.
  av._audioDriven = true;
  av._speaking = true;
  let audioMax = 0;
  for (let i = 0; i < 30; i++) {
    av.audioFrame(0.8, 0.5, 0.3, 0.2);
    av._speakFace(0.033, av._t);
    audioMax = Math.max(audioMax, av._mouth.aa || 0, av._mouth.oh || 0, av._mouth.ee || 0);
  }
  if (!(audioMax > 0.4)) problems.push('audio-driven lip-sync too weak: ' + audioMax);
  for (let i = 0; i < 40; i++) {
    av.audioFrame(0, 0, 0, 0);
    av._speakFace(0.033, av._t);
  }
  const audioMin = Math.max(av._mouth.aa || 0, av._mouth.ih || 0, av._mouth.ou || 0, av._mouth.ee || 0, av._mouth.oh || 0);
  if (audioMin > 0.05) problems.push('audio-driven mouth did not close on silence: ' + audioMin);
})();

// ---------------------------------------------------------------- app level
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

  const api = w.EvoxaAvatarAPI || {};
  for (const f of ['orbitBy', 'zoomBy', 'resetCamera']) {
    if (typeof api[f] !== 'function') problems.push('EvoxaAvatarAPI missing ' + f);
  }

  const AI = w.EvoxaAI;
  if (!AI || !AI.PROVIDERS || !AI.PROVIDERS.xai) problems.push('xAI provider missing');
  else {
    if (AI.PROVIDERS.xai.keyUrl !== 'https://console.x.ai') problems.push('xAI key URL wrong');
    const auto = AI.chain({ provider: 'auto', keys: { xai: 'test-key' }, models: {} }, false);
    if (!auto.some(c => c.id === 'xai')) problems.push('xAI not in auto chain: ' + auto.map(c => c.id).join(','));
    const only = AI.chain({ provider: 'xai', keys: { xai: 'test-key' }, models: {} }, false);
    if (!only.length || only[0].id !== 'xai') problems.push('xAI explicit routing wrong');
    if (only[0] && only[0].model !== AI.PROVIDERS.xai.defaultModel) problems.push('xAI default model mismatch');
  }

  const send = async (text) => {
    w.document.getElementById('input').value = text;
    w.document.getElementById('btnSend').click();
    await wait(700);
    const bubbles = w.document.querySelectorAll('.msg.bot .bubble');
    return (bubbles[bubbles.length - 1] || {}).textContent || '';
  };
  // 4.4: spoken camera/action phrases were removed with the whole action
  // system. These commands now get ordinary replies — no performed-action
  // claims, no leaked tags (word "actions" in fallback text is fine).
  const results = {};
  results.back = await send('show me your back');
  results.zoom = await send('zoom in');
  results.bracketDance = await send('[dance]');
  for (const k of Object.keys(results)) {
    if (!results[k] || !results[k].trim()) problems.push(k + ' empty reply');
    if (/\[ACTION|<\/?tool/i.test(results[k])) problems.push(k + ' leaked a tag: ' + JSON.stringify(results[k]));
    if (/dancing for you|here is my back|closer now|back to the front/i.test(results[k])) {
      problems.push(k + ' still claims a removed performance: ' + JSON.stringify(results[k]));
    }
  }
  if (errors.length) problems.push('page errors: ' + errors.join(' | '));

  const ok = !problems.length;
  console.log(JSON.stringify({ ok, problems, results }, null, 2));
  process.exit(ok ? 0 : 1);
});
