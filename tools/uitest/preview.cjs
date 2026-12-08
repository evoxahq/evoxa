/* Software raycast preview of the Evoxa 3D avatar.
 *
 * There is no headless browser in this workspace, so this renders the real rig
 * with the real Three.js scene using CPU raycasts and writes a PNG. It is a
 * developer aid, not a regression test: use it to check the silhouette, hair,
 * face planes and poses after changing evoxa3d.js.
 *
 * Usage: node preview.cjs [state] [face]
 *   state  idle | listening | thinking | speaking | wake | error | offline
 *   face   optional; close-up framing on the face
 * Output: build/preview-<state>[-face].png
 */
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const ROOT = path.resolve(__dirname, '../..');
const THREE = require(path.resolve(ROOT, 'app/assets/js/vendor/three.min.js'));

function ctx2d() {
  return {
    createRadialGradient() { return { addColorStop() { } }; },
    createLinearGradient() { return { addColorStop() { } }; },
    fillRect() { }, beginPath() { }, arc() { }, fill() { },
    set fillStyle(v) { }, get fillStyle() { return ''; }
  };
}
global.window = {
  THREE, devicePixelRatio: 1,
  matchMedia() { return { matches: false }; },
  addEventListener() { }, removeEventListener() { }, ResizeObserver: null
};
global.document = {
  hidden: false,
  createElement(tag) {
    if (tag !== 'canvas') return {};
    return { width: 0, height: 0, getContext: ctx2d };
  },
  addEventListener() { }, removeEventListener() { }
};
global.requestAnimationFrame = () => 1;
global.cancelAnimationFrame = () => { };
THREE.WebGLRenderer = function () {
  this.setClearColor = () => { }; this.setPixelRatio = () => { };
  this.setSize = () => { }; this.render = () => { }; this.dispose = () => { };
  this.info = { render: { calls: 0 }, memory: {} };
};
require(path.resolve(ROOT, 'app/assets/js/evoxa3d.js'));

const W = 156, H = 192;
const canvas = { parentElement: { clientWidth: W, clientHeight: H }, width: 0, height: 0 };
const a = new window.EvoxaAvatar(canvas);
if (!a.init()) throw new Error('init failed');
const state = process.argv[2] || 'idle';
const faceShot = process.argv[3] === 'face';
a.setState(state);
if (state === 'speaking') a.speak('Hello, I am Evoxa. This is how I look when I talk to you.');
a.scene.updateMatrixWorld(true);
// run a few frames to settle the pose
let t = performance.now();
for (let i = 0; i < 40; i++) { t += 33; a.frame(t); }
if (state === 'speaking') {
  // hold on a frame where the mouth is visibly open
  for (let i = 0; i < 200 && a.cavity.scale.y < 0.3; i++) { t += 20; a.frame(t); }
}
a.scene.updateMatrixWorld(true);

const cam = a.camera;
// close-up framing on the face
if (faceShot) {
  cam.position.set(0, 1.355, 0.50);
  cam.lookAt(0, 1.345, 0);
}
cam.aspect = W / H;
cam.updateProjectionMatrix();
cam.updateMatrixWorld(true);

const ray = new THREE.Raycaster();
ray.camera = cam;
const objs = [];
a.scene.traverse(o => { if (o.isMesh && o.visible) objs.push(o); });

const lightDir = new THREE.Vector3(0.35, 0.55, 0.75).normalize();
const buf = Buffer.alloc(W * H * 4);
const hitCount = {};
const nm = new THREE.Matrix3();
const nrm = new THREE.Vector3();

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const ndc = new THREE.Vector2((x + 0.5) / W * 2 - 1, -((y + 0.5) / H * 2 - 1));
    ray.setFromCamera(ndc, cam);
    const hits = ray.intersectObjects(objs, false);
    const hit = hits[0];
    const o = (y * W + x) * 4;
    if (!hit) {
      // background: soft vertical glow like the stage
      const d = Math.hypot(x / W - 0.5, y / H - 0.42);
      const g = Math.max(0, 1 - d * 2.1);
      buf[o] = 4 + g * 10; buf[o + 1] = 8 + g * 26; buf[o + 2] = 14 + g * 34; buf[o + 3] = 255;
      continue;
    }
    hitCount[hit.object.name || hit.object.type] = (hitCount[hit.object.name || hit.object.type] || 0) + 1;
    const mat = Array.isArray(hit.object.material) ? hit.object.material[0] : hit.object.material;
    const base = mat && mat.color ? mat.color : new THREE.Color(0xcccccc);
    let r = base.r, gg = base.g, b = base.b;
    if (mat && mat.emissive) { r += mat.emissive.r; gg += mat.emissive.g; b += mat.emissive.b; }
    // face normal in world space
    nrm.set(0, 0, 1);
    if (hit.face) {
      nm.getNormalMatrix(hit.object.matrixWorld);
      nrm.copy(hit.face.normal).applyMatrix3(nm).normalize();
    }
    if (nrm.dot(ray.ray.direction) > 0) nrm.negate();
    const lam = Math.max(0, nrm.dot(lightDir));
    const shade = 0.42 + 0.75 * lam;
    r *= shade; gg *= shade; b *= shade;
    // accent rim
    const rim = Math.pow(1 - Math.abs(nrm.dot(ray.ray.direction)), 3) * 0.35;
    r += rim * 0.13; gg += rim * 0.82; b += rim * 1.0;
    // depth fade
    const dpt = Math.min(1, Math.max(0, (hit.point.z + 0.3) / 0.7));
    const fog = 0.72 + 0.28 * dpt;
    r *= fog; gg *= fog; b *= fog;
    buf[o] = Math.max(0, Math.min(255, Math.round(Math.pow(r, 1 / 2.2) * 255)));
    buf[o + 1] = Math.max(0, Math.min(255, Math.round(Math.pow(gg, 1 / 2.2) * 255)));
    buf[o + 2] = Math.max(0, Math.min(255, Math.round(Math.pow(b, 1 / 2.2) * 255)));
    buf[o + 3] = 255;
  }
}

// --- minimal PNG encoder --------------------------------------------------
const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(b) {
  let c = -1;
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, c]);
}
const raw = Buffer.alloc((W * 4 + 1) * H);
for (let y = 0; y < H; y++) {
  raw[y * (W * 4 + 1)] = 0;
  buf.copy(raw, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
]);
const buildDir = path.resolve(ROOT, 'build');
fs.mkdirSync(buildDir, { recursive: true });
const out = path.join(buildDir, 'preview-' + state + (faceShot ? '-face' : '') + '.png');
fs.writeFileSync(out, png);
console.log(JSON.stringify({ out, bytes: png.length, topHits: Object.entries(hitCount).sort((p, q) => q[1] - p[1]).slice(0, 12) }, null, 2));
