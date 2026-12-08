/* Headless smoke test for the 3D avatar rig.
 *
 * There is no WebGL in Node, so the renderer is stubbed. Everything else —
 * geometry, materials, the animation rig, lip sync — is real Three.js r149,
 * which catches construction/runtime errors that a browserless CI cannot see.
 */
const path = require('path');
const THREE = require(path.resolve(__dirname, '../../app/assets/js/vendor/three.min.js'));

let calls = 0;
function ctx2d() {
  return {
    createRadialGradient() { return { addColorStop() { } }; },
    createLinearGradient() { return { addColorStop() { } }; },
    fillRect() { }, beginPath() { }, arc() { }, fill() { },
    set fillStyle(v) { }, get fillStyle() { return ''; }
  };
}

global.window = {
  THREE,
  devicePixelRatio: 2,
  matchMedia() { return { matches: false }; },
  addEventListener() { }, removeEventListener() { },
  ResizeObserver: null
};
global.document = {
  hidden: false,
  createElement(tag) {
    if (tag !== 'canvas') return {};
    return { width: 0, height: 0, getContext: ctx2d };
  },
  addEventListener() { }, removeEventListener() { }
};
global.requestAnimationFrame = () => { calls++; return calls; };
global.cancelAnimationFrame = () => { };

THREE.WebGLRenderer = function () {
  this.outputEncoding = 0;
  this.toneMapping = 0;
  this.toneMappingExposure = 1;
  this.setClearColor = () => { };
  this.setPixelRatio = () => { };
  this.setSize = () => { };
  this.render = () => { renders++; };
  this.dispose = () => { };
  this.info = { render: { calls: 0 }, memory: {} };
};
let renders = 0;

require(path.resolve(__dirname, '../../app/assets/js/evoxa3d.js'));

const canvas = {
  parentElement: { clientWidth: 390, clientHeight: 320 },
  width: 0, height: 0
};

const a = new window.EvoxaAvatar(canvas);
const ok = a.init();
if (!ok) throw new Error('avatar init returned false');

const states = ['idle', 'listening', 'thinking', 'speaking', 'wake', 'error', 'offline'];
let t = 1000;
for (const st of states) {
  a.setState(st);
  a.setLevel(st === 'listening' ? 0.8 : 0.2);
  for (let i = 0; i < 40; i++) { t += 33; a.frame(t); }
}

a.speak('Hello, I am Evoxa. Your message to Maa has been sent.');
for (let i = 0; i < 240; i++) { t += 33; a.frame(t); }

for (const accent of ['cyan', 'violet', 'emerald', 'amber', 'rose']) a.setAccent(accent);
for (const g of ['nod', 'wave', 'point', 'shrug', 'listen']) {
  a.gesture(g);
  for (let i = 0; i < 20; i++) { t += 33; a.frame(t); }
}
a.stopSpeak();

// lip sync must actually open the mouth, then close it when speech stops
// (speak() stamps its timeline with performance.now, so drive frames on the
// same clock instead of the synthetic rig clock used above)
let lt = performance.now();
a.speak('Hello there, I am Evoxa.');
let maxCavity = 0;
for (let i = 0; i < 120; i++) {
  lt += 33; a.frame(lt);
  maxCavity = Math.max(maxCavity, a.cavity.scale.y);
}
a.stopSpeak();
for (let i = 0; i < 40; i++) { lt += 33; a.frame(lt); }
const closedCavity = a.cavity.scale.y;

// --- assertions -----------------------------------------------------------
const problems = [];
if (maxCavity < 0.18) problems.push('lip sync did not open the mouth (' + maxCavity.toFixed(3) + ')');
if (closedCavity > 0.12) problems.push('mouth stayed open after stopSpeak (' + closedCavity.toFixed(3) + ')');
function finiteVec(v, label) {
  if (!isFinite(v.x) || !isFinite(v.y) || !isFinite(v.z)) problems.push(label + ' not finite');
}

const box = new THREE.Box3();
a.scene.updateMatrixWorld(true);
box.setFromObject(a.head);
finiteVec(box.min, 'head box min');
finiteVec(box.max, 'head box max');

for (const k of ['L', 'R']) {
  const e = a.eyes[k];
  finiteVec(e.face.position, 'eye ' + k);
  if (e.lid.scale.y <= 0) problems.push('lid ' + k + ' collapsed');
  const irisPos = new THREE.Vector3();
  e.look.children[0].getWorldPosition(irisPos);
  finiteVec(irisPos, 'iris ' + k);
}

if (!a.rig || !a.hips || a.hips.children.length < 3) problems.push('rig hierarchy incomplete');
if (box.max.y > 1.75 || box.min.y < 1.0) problems.push('head out of frame: ' + box.min.y + '..' + box.max.y);
if (a.camera.position.z < 1.2 || a.camera.position.z > 2.4) problems.push('odd camera distance ' + a.camera.position.z);

// project the top and bottom of the head into clip space
const cam = a.camera;
const top = new THREE.Vector3(0, a.head.getWorldPosition(new THREE.Vector3()).y + 0.19, 0.05).project(cam);
const chin = new THREE.Vector3(0, a.head.getWorldPosition(new THREE.Vector3()).y - 0.11, 0.05).project(cam);
if (Math.abs(top.y) > 1.05 || Math.abs(chin.y) > 1.05) problems.push('head clipped by camera');

// --- front-facing probes: is each feature actually in front of the skull?
a.setState('idle');
a.scene.updateMatrixWorld(true);
const headPos = a.head.getWorldPosition(new THREE.Vector3());
const probes = [
  ['eye L', a.eyes.L.face],
  ['eye R', a.eyes.R.face],
  ['mouth', a.cavity],
  ['nose', a.nose || a.head.children.find(o => o.name === 'nose')],
  ['cheek', null, 0.062, -0.045]
];
const ray = new THREE.Raycaster();
ray.camera = a.camera;
const hits = {};
for (const [label, obj, mx, my] of probes) {
  let origin;
  if (obj) {
    origin = obj.getWorldPosition(new THREE.Vector3());
    origin.z = 1.2;
  } else {
    origin = new THREE.Vector3(headPos.x + mx, headPos.y + my, 1.2);
  }
  ray.set(origin, new THREE.Vector3(0, 0, -1));
  const hit = ray.intersectObject(a.head, true).filter(h => !h.object.isSprite)[0];
  if (!hit) problems.push('probe ' + label + ' hit nothing');
  hits[label] = hit ? { name: hit.object.name || hit.object.type, z: +(hit.point.z - headPos.z).toFixed(4) } : null;
}
const wantEye = /sclera|iris|glint|pupil|lid|lash/i;
const eyeHits = ['eye L', 'eye R'].map(k => hits[k] && hits[k].name);
for (let i = 0; i < 2; i++) {
  if (!eyeHits[i] || !wantEye.test(eyeHits[i])) problems.push('eye probe hit ' + eyeHits[i]);
}
if (!hits.mouth || !/cavity|lips?|tongue/i.test(hits.mouth.name)) problems.push('mouth hidden behind ' + (hits.mouth && hits.mouth.name));
if (!hits.nose || hits.nose.name !== 'nose') problems.push('nose hidden behind ' + (hits.nose && hits.nose.name));

console.log(JSON.stringify({
  ok,
  renders,
  headWorldY: +a.head.getWorldPosition(new THREE.Vector3()).y.toFixed(3),
  headBox: {
    min: [+box.min.x.toFixed(3), +box.min.y.toFixed(3), +box.min.z.toFixed(3)],
    max: [+box.max.x.toFixed(3), +box.max.y.toFixed(3), +box.max.z.toFixed(3)]
  },
  cameraZ: +a.camera.position.z.toFixed(3),
  headClipY: [+top.y.toFixed(2), +chin.y.toFixed(2)],
  hits,
  sceneObjects: (() => { let n = 0; a.scene.traverse(() => n++); return n; })(),
  problems
}, null, 2));

if (problems.length) process.exit(1);
