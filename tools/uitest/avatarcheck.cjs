/* Integrity test for the live 3D companion.
 *
 * There is no WebGL in Node, so the renderer cannot be rasterised here. This
 * checks everything that actually ships:
 *   - the attached VRM parses as GLB / VRM 0.x and is redistributable
 *   - the bones, expressions and spring-bone groups the rig relies on exist
 *   - the viewer script parses, exposes the full native-facing API and does
 *     the three-vrm mobile optimisations
 *   - the app wires the transparent WebView, emotion parser, TTS analyser and
 *     AvatarController together
 *   - assets are stored unprotected in the APK and the version is current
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
function text(p) { return read(p).toString('utf8'); }

// ----------------------------------------------------------------- VRM file
const modelPath = 'app/src/main/assets/avatar.vrm';
let vrmJson = null;
if (!exists(modelPath)) {
  problems.push(modelPath + ' is missing');
} else {
  const buf = read(modelPath);
  info.modelBytes = buf.length;
  info.modelSha256 = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
  try {
    if (buf.toString('ascii', 0, 4) !== 'glTF') problems.push('model is not a GLB');
    if (buf.readUInt32LE(4) !== 2) problems.push('unexpected glTF container version');
    const jsonLen = buf.readUInt32LE(12);
    vrmJson = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  } catch (e) {
    problems.push('could not parse GLB/VRM: ' + e.message);
  }
}

if (vrmJson) {
  const vrm = vrmJson.extensions && vrmJson.extensions.VRM;
  if (!vrm) {
    problems.push('no VRM extension (not a VRM avatar)');
  } else {
    info.title = vrm.meta && vrm.meta.title;
    info.license = vrm.meta && vrm.meta.licenseName;
    const lic = String((vrm.meta && vrm.meta.licenseName) || '').toLowerCase();
    const licUrl = String((vrm.meta && vrm.meta.otherLicenseUrl) || '');
    const permissive = String(vrm.meta && vrm.meta.allowedUserName).toLowerCase() === 'everyone' &&
      /redistribution=allow/.test(licUrl) && /modification=allow/.test(licUrl);
    if (lic !== 'cc0' && !permissive) problems.push('model licence is not redistributable');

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
    for (const e of ['a', 'i', 'u', 'e', 'o', 'blink', 'joy', 'angry', 'fun']) {
      if (!exprs.has(e)) problems.push('expression missing: ' + e);
    }
    const spring = (vrm.secondaryAnimation && vrm.secondaryAnimation.boneGroups || []).length;
    info.springGroups = spring;
    if (spring < 1) problems.push('no spring-bone groups (hair/clothes will not move)');
    if (bufLength() > 40 * 1024 * 1024) problems.push('model is too large for a phone build');
  }
}
function bufLength() { try { return read(modelPath).length; } catch (e) { return 0; } }

// ------------------------------------------------------------ browser module
const modulePath = 'app/src/main/assets/vrm_viewer/evoxa-vrm.js';
let src = '';
if (!exists(modulePath)) problems.push(modulePath + ' is missing');
else {
  src = text(modulePath);
  try { new vm.Script(src, { filename: modulePath }); }
  catch (e) { problems.push('evoxa-vrm.js does not parse: ' + e.message); }
  for (const api of ['setState', 'setLevel', 'setAccent', 'speak', 'stopSpeak', 'gesture',
    'setEmotion', 'lookAt', 'audioFrame', 'doAction', 'setAuto', 'dispose']) {
    if (!new RegExp('EvoxaAvatar\\.prototype\\.' + api + '\\s*=').test(src)) {
      problems.push('EvoxaAvatar API missing: ' + api);
    }
  }
  if (!/onFallback/.test(src) || !/onReady/.test(src)) problems.push('ready/fallback hooks missing');
  if (!/VRMLoaderPlugin/.test(src)) problems.push('module does not register the VRM loader plugin');
  if (!/MODEL = window\.EVOXA_AVATAR_MODEL \|\| 'avatar\.vrm'/.test(src)) problems.push('model URL is not avatar.vrm');
  if (!/combineMorphs/.test(src)) problems.push('VRMUtils.combineMorphs is not used');
  if (!/removeUnnecessaryVertices/.test(src)) problems.push('VRMUtils.removeUnnecessaryVertices is not used');
  if (!/combineSkeletons/.test(src)) problems.push('VRMUtils.combineSkeletons is not used');
  if (!/frustumCulled = false/.test(src)) problems.push('skinned meshes are not kept un-culled');
  if (!/vrm\.update\(dt\)/.test(src)) problems.push('VRM spring bones/expressions never updated');
  if (!/getNormalizedBoneNode/.test(src)) problems.push('module does not drive humanoid bones');
  if (/_addCollar/.test(src)) problems.push('procedural collar still present (the attached model has clothing)');
  if (!/requestAnimationFrame/.test(src) || /_acc < 0\.032/.test(src)) problems.push('renderer is not running at full frame rate');
  for (const clip of ['dance', 'sleep', 'kiss', 'hug', 'sit', 'jump', 'spin', 'bow', 'clap', 'cry', 'heart_hands']) {
    if (!new RegExp("name === '" + clip + "'").test(src)) problems.push('action clip missing: ' + clip);
  }
  if (!/_autoAction/.test(src) || !/AUTO_ACTIONS/.test(src)) problems.push('avatar has no self-directed idle actions');
  // Studio clarity pass (3.0): no tone-mapping blow-out, one key light,
  // hi-dpi rendering, max texture anisotropy, mixer-driven motion clips.
  if (/ACESFilmicToneMapping/.test(src)) problems.push('renderer still uses ACES tone mapping');
  if (!/NoToneMapping/.test(src)) problems.push('renderer does not use NoToneMapping');
  if (!/antialias:\s*true/.test(src)) problems.push('renderer AA is off');
  if (!/Math\.min\(window\.devicePixelRatio \|\| 1, 2\.5\)/.test(src)) problems.push('pixel ratio is not capped at 2.5');
  if (/new T\.PointLight|new T\.HemisphereLight/.test(src)) problems.push('extra lights still bleach the MToon shading');
  if (!/getMaxAnisotropy/.test(src)) problems.push('texture anisotropy is not maximised');
  if (!/AnimationMixer/.test(src) || !/crossFadeTo/.test(src)) problems.push('no mixer crossfade state machine');
  if (!/_bakeClip/.test(src)) problems.push('VRMA clips are not retarget-baked');
  for (const clip of ['idle', 'thinking', 'talking', 'greeting', 'dance', 'clap', 'sleepy', 'stretch', 'walk']) {
    if (!exists('app/src/main/assets/vrm_viewer/animations/' + clip + '.vrma')) problems.push('bundled clip missing: ' + clip);
  }
}

// --------------------------------------------------------------- vendor lib
const vendorPath = 'app/src/main/assets/vrm_viewer/three-vrm.min.js';
if (!exists(vendorPath)) problems.push(vendorPath + ' is missing');
else {
  const bundle = text(vendorPath);
  info.vendorBytes = bundle.length;
  if (bundle.length < 500 * 1024) problems.push('vendor bundle looks too small');
  for (const sym of ['THREE_VRM', 'GLTFLoader', 'VRMLoaderPlugin']) {
    if (!bundle.includes(sym)) problems.push('vendor bundle missing ' + sym);
  }
}

// ------------------------------------------------------------ emotion parser
const emotionPath = 'app/assets/js/emotion.js';
if (!exists(emotionPath)) problems.push(emotionPath + ' is missing');
else {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(text(emotionPath), sandbox, { filename: emotionPath });
  const E = sandbox.window.EvoxaEmotion;
  if (!E) problems.push('EvoxaEmotion not exported');
  else {
    const p = E.parse('[HAPPY] Hello [THINKING] there.');
    info.emotionParse = p.text;
    if (p.text !== 'Hello there.') problems.push('emotion parser leaves tags or drops text: ' + JSON.stringify(p.text));
    if (p.emotion !== 'thinking') problems.push('emotion parser did not report the last emotion');
    if (p.cues.length !== 2) problems.push('emotion parser did not record both cues');
    const pa = E.parse('[HAPPY][ACTION:blow_kiss] Hello there.');
    if (pa.text !== 'Hello there.') problems.push('action parser leaves tags in the transcript: ' + JSON.stringify(pa.text));
    if (!pa.actions || pa.actions.length !== 1 || pa.actions[0].name !== 'blow_kiss') problems.push('action parser did not report the action');
  }
}

// ------------------------------------------------------------------ app wiring
const html = text('app/assets/index.html');
if (!/vrm_viewer\/three-vrm\.min\.js/.test(html)) problems.push('index.html does not load the bundled viewer runtime');
if (!/vrm_viewer\/evoxa-vrm\.js/.test(html)) problems.push('index.html does not load evoxa-vrm.js');
if (!/js\/emotion\.js/.test(html)) problems.push('index.html does not load emotion.js');
if (!/id="avatar3d"/.test(html)) problems.push('avatar canvas missing');

const app = text('app/assets/js/app.js');
if (!/new window\.EvoxaAvatar/.test(app)) problems.push('app.js never creates the VRM avatar');
if (!/onFallback/.test(app)) problems.push('app.js has no orb fallback for a failed avatar');
if (!/window\.EvoxaAvatarAPI/.test(app)) problems.push('app.js does not expose EvoxaAvatarAPI to native');
if (!/EvoxaEmotion/.test(app)) problems.push('app.js does not use the emotion parser');
if (!/doAction/.test(app) || !/actionFromCommand/.test(app)) problems.push('app.js does not trigger avatar actions');
if (!/ACTION:/.test(app) && !/ACTION\./.test(app)) problems.push('system prompt does not teach action tags');
if (!/notifyReady/.test(app)) problems.push('app.js never tells native the avatar is ready');
const system = app.slice(app.indexOf('function buildSystem'), app.indexOf('function friendlyTool'));
for (const tag of ['HAPPY', 'THINKING', 'SURPRISED', 'PLAYFUL', 'SERIOUS']) {
  if (!system.includes(tag)) problems.push('system prompt missing emotion rule ' + tag);
}
if (!/ACTION:name/.test(system)) problems.push('system prompt missing physical performance rules');

// ------------------------------------------------------------- native wiring
const main = text('app/src/ai/evoxa/app/MainActivity.java');
if (!/new VrmAvatarView/.test(main)) problems.push('MainActivity does not use the transparent VRM view');
if (!/AvatarController/.test(main)) problems.push('MainActivity does not create AvatarController');
if (!/TtsLipSync/.test(main)) problems.push('MainActivity does not use the TTS lip-sync engine');
if (!/EvoxaAvatarNative/.test(main)) problems.push('avatar controller is not exposed to JS');
if (!/EmotionTagParser\.parse/.test(main)) problems.push('native TTS does not strip emotion tags');
if (!/avatar\.doAction/.test(main)) problems.push('native TTS does not forward action tags');
for (const f of ['AvatarController.java', 'VrmAvatarView.java', 'TtsLipSync.java', 'EmotionTagParser.java']) {
  const p = 'app/src/ai/evoxa/app/' + f;
  if (!exists(p)) problems.push(p + ' is missing');
  else {
    const s = text(p);
    if (f === 'AvatarController.java' && !/@JavascriptInterface/.test(s)) problems.push(f + ' has no JavascriptInterface');
    if (f === 'TtsLipSync.java' && !/synthesizeToFile/.test(s)) problems.push(f + ' does not synthesise the TTS audio for analysis');
    if (f === 'TtsLipSync.java' && !/audioFrame/.test(s)) problems.push(f + ' never sends mouth frames');
    if (f === 'TtsLipSync.java' && !/short\[\] pcm/.test(s)) problems.push(f + ' does not decode the synthesised PCM');
    if (f === 'EmotionTagParser.java' && !/ACTION/.test(s)) problems.push(f + ' does not parse action tags');
  }
}

// --------------------------------------------------------------- build/version
const manifest = text('app/AndroidManifest.xml');
if (!/versionCode="21"/.test(manifest) || !/versionName="3.0"/.test(manifest)) {
  problems.push('manifest is not version 3.0 / code 21');
}
const build = text('tools/build.sh');
if (!/-0 \.vrm -0 \.glb/.test(build)) problems.push('build.sh does not store VRM/GLB assets uncompressed');
if (!/app\/src\/main\/assets/.test(build)) problems.push('build.sh does not copy app/src/main/assets');
if (!/--version-code 21/.test(build) || !/--version-name 3\.0/.test(build)) {
  problems.push('build.sh is not version 3.0 / code 21');
}

console.log(JSON.stringify({ model: info, problems }, null, 2));
if (problems.length) process.exit(1);
