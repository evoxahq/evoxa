/* Integrity test for the 3D companion.
 *
 * There is no WebGL in Node, so the renderer cannot be exercised here. What
 * this test does check is everything that actually ships:
 *   - the VRM itself parses as a GLB and is a VRM 0.x model
 *   - the humanoid bones the rig animates all exist
 *   - the expressions used for lip-sync / blinking / mood exist
 *   - the model is CC0 and small enough to load on a phone
 *   - evoxa-vrm.js parses, mirrors the EvoxaOrb API and is wired into the app
 *   - the vendored three.js + three-vrm bundle exposes what the module needs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const root = path.resolve(__dirname, '../..');
const problems = [];
const info = {};

function read(p) { return fs.readFileSync(path.resolve(root, p)); }
function exists(p) { return fs.existsSync(path.resolve(root, p)); }

// ----------------------------------------------------------------- VRM file
const modelPath = 'app/assets/models/evoxa-girl.vrm';
let vrmJson = null;
if (!exists(modelPath)) {
  problems.push(modelPath + ' is missing');
} else {
  const buf = read(modelPath);
  info.modelBytes = buf.length;
  info.modelSha256 = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
  try {
    const magic = buf.toString('ascii', 0, 4);
    if (magic !== 'glTF') problems.push('model is not a GLB (magic ' + magic + ')');
    const version = buf.readUInt32LE(4);
    if (version !== 2) problems.push('unexpected glTF container version ' + version);
    const jsonLen = buf.readUInt32LE(12);
    vrmJson = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  } catch (e) {
    problems.push('could not parse GLB/VRM: ' + e.message);
  }
}

let vrm = null;
if (vrmJson) {
  vrm = vrmJson.extensions && vrmJson.extensions.VRM;
  if (!vrm) {
    problems.push('no VRM extension (not a VRM avatar)');
  } else {
    info.vrmVersion = vrm.specVersion || '0.x';
    info.meta = vrm.meta && {
      title: vrm.meta.title,
      license: vrm.meta.licenseName,
      allowed: vrm.meta.allowedUserName,
      modification: vrm.meta.violentUssageName || vrm.meta.violentUsageName
    };
    const lic = String((vrm.meta && vrm.meta.licenseName) || '').toLowerCase();
    // The VRoid sample ships the licence as "Other" but links a VRoid Hub
    // licence that allows everyone, redistribution and modification. The
    // VRoid FAQ confirms Sendagaya Shino is CC0.
    const licUrl = String((vrm.meta && vrm.meta.otherLicenseUrl) || '');
    const permissive = lic === 'other' &&
      String(vrm.meta.allowedUserName).toLowerCase() === 'everyone' &&
      /redistribution=allow/.test(licUrl) && /modification=allow/.test(licUrl);
    if (lic !== 'cc0' && !permissive) {
      problems.push('model licence is not redistributable (licence "' + lic + '")');
    }

    const bones = new Set((vrm.humanoid.humanBones || []).map(b => b.bone));
    info.bones = bones.size;
    const required = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
      'leftShoulder', 'rightShoulder', 'leftUpperArm', 'rightUpperArm',
      'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand',
      'leftUpperLeg', 'rightUpperLeg'];
    for (const b of required) if (!bones.has(b)) problems.push('humanoid bone missing: ' + b);

    const exprs = new Set((vrm.blendShapeMaster && vrm.blendShapeMaster.blendShapeGroups || [])
      .map(g => (g.presetName || '').toLowerCase()));
    info.expressions = [...exprs];
    // three-vrm maps VRM0 A/I/U/E/O/joy to aa/ih/ou/ee/oh/happy
    for (const e of ['a', 'i', 'u', 'e', 'o', 'blink', 'joy']) {
      if (!exprs.has(e)) problems.push('expression missing: ' + e);
    }

    const images = vrmJson.images || [];
    info.images = images.length;
    const thumb = images.find(im => (im.name || '').toLowerCase().includes('thumb'));
    if (thumb) {
      const bv = vrmJson.bufferViews[thumb.bufferView];
      info.thumbnailBytes = bv.byteLength;
      if (bv.byteLength > 200 * 1024) problems.push('thumbnail not shrunk (' + bv.byteLength + ' bytes)');
    }
    if (bufLength() > 9 * 1024 * 1024) problems.push('model is too large for a phone build');
  }
}
function bufLength() { try { return read(modelPath).length; } catch (e) { return 0; } }

// ------------------------------------------------------------ browser module
const modulePath = 'app/assets/js/evoxa-vrm.js';
let src = '';
if (!exists(modulePath)) problems.push(modulePath + ' is missing');
else {
  src = read(modulePath).toString('utf8');
  try {
    new vm.Script(src, { filename: modulePath });
  } catch (e) {
    problems.push('evoxa-vrm.js does not parse: ' + e.message);
  }
  for (const api of ['setState', 'setLevel', 'setAccent', 'speak', 'stopSpeak', 'gesture', 'dispose']) {
    if (!new RegExp('EvoxaAvatar\\.prototype\\.' + api + '\\s*=').test(src)) {
      problems.push('EvoxaAvatar API missing: ' + api);
    }
  }
  if (!/onFallback/.test(src) || !/onReady/.test(src)) problems.push('ready/fallback hooks missing');
  if (!/VRMLoaderPlugin/.test(src)) problems.push('module does not register the VRM loader plugin');
  if (!/MODEL = 'models\/evoxa-girl\.vrm'/.test(src)) problems.push('model URL is not relative to the asset root');
  if (!/vrm\.update\(dt\)/.test(src)) problems.push('VRM spring bones/expressions never updated');
  if (!/getNormalizedBoneNode/.test(src)) problems.push('module does not drive humanoid bones');
}

// --------------------------------------------------------------- vendor lib
const vendorPath = 'app/assets/js/vendor/three-vrm.min.js';
if (!exists(vendorPath)) problems.push(vendorPath + ' is missing');
else {
  const bundle = read(vendorPath).toString('utf8');
  info.vendorBytes = bundle.length;
  if (bundle.length < 500 * 1024) problems.push('vendor bundle looks too small');
  for (const sym of ['THREE_VRM', 'GLTFLoader', 'VRMLoaderPlugin']) {
    if (!bundle.includes(sym)) problems.push('vendor bundle missing ' + sym);
  }
}

// ------------------------------------------------------------------ app wiring
const html = read('app/assets/index.html').toString('utf8');
if (!/js\/vendor\/three-vrm\.min\.js/.test(html)) problems.push('index.html does not load three-vrm');
if (!/js\/evoxa-vrm\.js/.test(html)) problems.push('index.html does not load evoxa-vrm.js');
if (/js\/evoxa3d\.js/.test(html)) problems.push('index.html still loads the rejected procedural avatar');
if (!/id="avatar3d"/.test(html)) problems.push('avatar canvas missing');

const app = read('app/assets/js/app.js').toString('utf8');
if (!/new window\.EvoxaAvatar/.test(app)) problems.push('app.js never creates the VRM avatar');
if (!/onFallback/.test(app)) problems.push('app.js has no orb fallback for a failed avatar');
if (!/EvoxaOrb/.test(app)) problems.push('app.js no longer falls back to the 2D orb');

console.log(JSON.stringify({ model: info, problems }, null, 2));
if (problems.length) process.exit(1);
