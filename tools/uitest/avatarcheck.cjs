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
    // Exception (4.3): the project owner's own VRoid model ("Evoxa"), bundled
    // at their request for their personal sideloaded build. Its export terms
    // disallow modification/redistribution (recorded in CREDITS.txt) — keep
    // this exception only while the model remains self-supplied.
    const selfSupplied = info.title === 'Evoxa' && String(vrm.meta && vrm.meta.author) === 'Evoxa';
    if (lic !== 'cc0' && !permissive && !selfSupplied) problems.push('model licence is not redistributable');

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
  for (const api of ['setState', 'setLevel', 'setAccent', 'speak', 'stopSpeak',
    'setEmotion', 'lookAt', 'audioFrame', 'dispose',
    'orbitBy', 'zoomBy', 'resetCamera']) {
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
  // 4.7: clip-only action system restored (real mocap). The old procedural
  // pose library must stay gone.
  if (/_poseAction|AUTO_ACTIONS|_autoAction|reactTap|sitOnMessage/.test(src)) {
    problems.push('removed procedural pose system still present in viewer');
  }
  // Studio clarity pass (3.0): no tone-mapping blow-out, one key light,
  // hi-dpi rendering, max texture anisotropy, mixer-driven motion clips.
  if (/ACESFilmicToneMapping/.test(src)) problems.push('renderer still uses ACES tone mapping');
  if (!/NoToneMapping/.test(src)) problems.push('renderer does not use NoToneMapping');
  if (!/antialias:\s*true/.test(src)) problems.push('renderer AA is off');
  if (!/Math\.min\(window\.devicePixelRatio \|\| 1, 3\)/.test(src)) problems.push('pixel ratio cap changed unexpectedly');
  if (/new T\.PointLight|new T\.HemisphereLight/.test(src)) problems.push('extra lights still bleach the MToon shading');
  if (!/getMaxAnisotropy/.test(src)) problems.push('texture anisotropy is not maximised');
  if (/AnimationMixer|_bakeClip|_syncStateClip/.test(src)) problems.push('removed clip/mixer system still present in viewer');
  for (const clip of ['idle_relaxed', 'idle_shift', 'idle_curious', 'think_chin', 'talk_1', 'greeting_src', 'dance', 'blow_kiss']) {
    if (exists('app/src/main/assets/vrm_viewer/animations/' + clip + '.vrma')) problems.push('removed clip still shipped: ' + clip);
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
if (/actionFromCommand|DIRECTOR_POOL|floatBubbleAction/.test(app)) problems.push('hardcoded/bubble action triggers still present in app.js');
if (!/notifyReady/.test(app)) problems.push('app.js never tells native the avatar is ready');
const system = app.slice(app.indexOf('function buildSystem'), app.indexOf('function friendlyTool'));
for (const tag of ['HAPPY', 'THINKING', 'SURPRISED', 'PLAYFUL', 'SERIOUS']) {
  if (!system.includes(tag)) problems.push('system prompt missing emotion rule ' + tag);
}
if (!/NO actions, motions, expressions/.test(system)) problems.push('system prompt missing frozen no-actions instruction');
if (/\[ACT:/.test(system)) problems.push('removed ACT tags still in prompt');
if (/THINK_CHIN/.test(system)) problems.push('removed think_chin tag still in prompt (backward-bend clip)');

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
if (!/versionCode="(?:8[45]|9[0-3]|1[01][0-9])"/.test(manifest) || !/versionName="(?:8\.[45]|9\.[0-3]|10\.[0-3](?:\.[0-9]+)?)"/.test(manifest)) {
  problems.push('manifest is not current version (10.0 / code 100)');
}
if (!/android\.permission\.ACCESS_NETWORK_STATE/.test(manifest)) {
  problems.push('manifest missing ACCESS_NETWORK_STATE (header permanently OFF)');
}
if (!/android\.permission\.WRITE_SETTINGS/.test(manifest)) {
  problems.push('manifest does not declare WRITE_SETTINGS (app invisible in Modify-system-settings list)');
}
const build = text('tools/build.sh');
if (!/-0 \.vrm -0 \.glb/.test(build)) problems.push('build.sh does not store VRM/GLB assets uncompressed');
if (!/app\/src\/main\/assets/.test(build)) problems.push('build.sh does not copy app/src/main/assets');
if (!/--version-code (?:8[45]|9[0-3]|1[01][0-9])/.test(build) || !/--version-name (?:8\.[45]|9\.[0-3]|10\.[0-3](?:\.[0-9]+)?)/.test(build)) {
  problems.push('build.sh is not current version (10.0 / code 100)');
}
// Frozen face (4.6.1): freeze driver present.
if (!/_freezeFace/.test(text('app/src/main/assets/vrm_viewer/evoxa-vrm.js'))) problems.push('freezeFace missing');
// New modular model (4.3): expression fallback driver present.
if (!/_buildMorphDriver/.test(text('app/src/main/assets/vrm_viewer/evoxa-vrm.js'))) problems.push('morph fallback driver missing');
// Custom endpoints (4.2): multiple OpenAI-compatible providers.
const aiNow = text('app/assets/js/ai.js');
if (!/registerCustom/.test(aiNow) || !/customEntries/.test(aiNow)) problems.push('custom endpoint plumbing missing');
if (!/id="customList"/.test(text('app/assets/index.html'))) problems.push('custom endpoint UI missing');
// Relationship engine (4.1): affinity/mood/mature gate wired, hairstyle gone.
const appRel = text('app/assets/js/app.js');
if (!/function relLevel/.test(appRel) || !/adjustAffinity/.test(appRel)) problems.push('relationship engine missing');
if (!/MATURE MODE IS ON/.test(appRel)) problems.push('mature-mode prompt guardrail missing');
if (/setHairstyle|_buildHairStyles/.test(text('app/src/main/assets/vrm_viewer/evoxa-vrm.js'))) problems.push('discarded hairstyle system still present in viewer');
if (!/id="relFill"/.test(text('app/assets/index.html'))) problems.push('relationship UI missing');
// Aurora Glass perf rules: no animated background blur / blend layers.
const cssNow = text('app/assets/css/app.css');
if (/animation: drift|mix-blend-mode/.test(cssNow)) problems.push('expensive animated/blended background layer returned');
if (!/content-visibility: auto/.test(cssNow)) problems.push('msg content-visibility missing');
const appMedia = text('app/assets/js/app.js');
if (!/look_at_image/.test(appMedia) || !/fetchMediaAsDataUrl/.test(appMedia)) problems.push('linked-media viewing path missing');
if (!/look_at_image/.test(text('app/assets/js/ai.js'))) problems.push('TOOL_HELP missing look_at_image');
// Link previews + anti-lag (3.9).
if (!exists('app/assets/js/previews.js')) problems.push('previews.js missing');
if (!/js\/previews\.js/.test(text('app/assets/index.html'))) problems.push('index.html does not load previews.js');
const vrmSrc39 = text('app/src/main/assets/vrm_viewer/evoxa-vrm.js');
if (!/_frameEma/.test(vrmSrc39) || !/_dprCur/.test(vrmSrc39)) problems.push('adaptive DPR missing from viewer');
if (!/lastPaintAt/.test(text('app/assets/js/app.js'))) problems.push('stream paint throttle missing');
if (!/setRenderZoom/.test(text('app/src/main/assets/vrm_viewer/evoxa-vrm.js'))) problems.push('render-zoom resize missing from viewer');
// Touch-driven float drag (3.7.2): fd state machine + touchmove blocking.
const appDrag = text('app/assets/js/app.js');
for (const needle of ['function fdBegin', 'function fdMoveTo', 'function fdPinchMove', 'function fdEnd',
  "addEventListener('touchmove'", "addEventListener('touchstart'", 'fdApplyTransform']) {
  if (!appDrag.includes(needle)) problems.push('float drag wiring missing: ' + needle);
}
if (!/transform-origin: 0 0/.test(text('app/assets/css/app.css'))) problems.push('float stage transform-origin missing');
// Drag lock (3.7.2, kept): touch-action lock while grabbing her window.
const appNow = text('app/assets/js/app.js');
if (!/touchAction = 'none'/.test(appNow)) problems.push('float drag touch-action lock missing');
// Click-through float: stage ignores pointer events, frame fractions exported.
if (!/body\.float-mode \.stage \{[^}]*pointer-events: none/.test(text('app/assets/css/app.css'))) problems.push('float stage not click-through');
if (!/frameFractions/.test(text('app/src/main/assets/vrm_viewer/evoxa-vrm.js'))) problems.push('frameFractions missing from viewer');
const vrmSrcNow = text('app/src/main/assets/vrm_viewer/evoxa-vrm.js');
if (!/setFullBody/.test(vrmSrcNow) || !/_fullBody/.test(vrmSrcNow)) problems.push('full-body float framing missing from evoxa-vrm.js');
if (!/body\.float-mode \.stage \{[^}]*background: transparent/.test(text('app/assets/css/app.css'))) problems.push('float stage is not borderless/transparent');
// Floating layout (3.6, manual controls kept in 4.4): setLayout/floatRect wired.
const appFloat = text('app/assets/js/app.js');
for (const needle of ['function setLayout', 'function floatRectNow', 'function applyFloatRect',
  "S.layoutMode === 'float'"]) {
  if (!appFloat.includes(needle)) problems.push('floating layout wiring missing: ' + needle);
}
const appCss = text('app/assets/css/app.css');
if (!/body\.float-mode \.stage/.test(appCss)) problems.push('float-mode stage CSS missing');
if (!/id="layoutSel"/.test(text('app/assets/index.html'))) problems.push('layout selector missing from settings');
// 3.5 line kept at the user's request (their phone binds this config fine
// and screenshots work): canTakeScreenshot stays declared. Lifecycle
// callbacks must still be Throwable-guarded so nothing can mark the
// service malfunctioning from an exception.
const a11yXml = text('app/res/xml/evoxa_accessibility.xml');
if (!/canTakeScreenshot="true"/.test(a11yXml)) problems.push('accessibility config missing canTakeScreenshot (3.5 line: API30 screenshot callback refused)');
const a11ySvcSrc = text('app/src/ai/evoxa/app/EvoxaA11yService.java');
if (!/onServiceConnectedGuarded/.test(a11ySvcSrc) || !/onAccessibilityEventGuarded/.test(a11ySvcSrc)) problems.push('a11y lifecycle Throwable guards missing');
// Native capabilities (3.3): the 8-module package + router + bridge stay wired.
for (const f of ['CapabilityResult', 'CapabilityPermissionsChecker', 'AppControlManager',
  'BrowserManager', 'VolumeManagerHelper', 'BrightnessManagerHelper', 'PowerManagerHelper',
  'FileManagerHelper', 'ScreenshotManagerHelper', 'ClipboardManagerHelper', 'EvoxaCapabilityRouter']) {
  if (!exists('app/src/ai/evoxa/app/capabilities/' + f + '.java')) problems.push('capability file missing: ' + f);
}
const router = exists('app/src/ai/evoxa/app/capabilities/EvoxaCapabilityRouter.java')
  ? text('app/src/ai/evoxa/app/capabilities/EvoxaCapabilityRouter.java') : '';
for (const tool of ['app_open', 'browser_search', 'volume_set', 'brightness_set', 'power_status',
  'files_search', 'screenshot_capture', 'clipboard_read', 'capabilities_status']) {
  if (!router.includes('"' + tool + '"')) problems.push('router missing tool: ' + tool);
}
const mainAct = text('app/src/ai/evoxa/app/MainActivity.java');
if (!/public String capability\(/.test(mainAct)) problems.push('MainActivity capability bridge missing');
if (!/capabilities\/\*.java/.test(build)) problems.push('build.sh does not compile the capabilities package');
if (!/<action android:name="android.intent.action.MAIN" \/>/.test(manifest)) problems.push('manifest missing MAIN/LAUNCHER queries intent');
const a11ySvc = text('app/src/ai/evoxa/app/EvoxaA11yService.java');
if (!/performGlobalActionByName/.test(a11ySvc) || !/captureScreenshot/.test(a11ySvc)) problems.push('a11y global-action/screenshot helpers missing');
const aiSrc = text('app/assets/js/ai.js');
for (const t of ['brightness_set', 'volume_set', 'lock_screen', 'screenshot', 'clipboard_read', 'files_search']) {
  if (!aiSrc.includes("'" + t + " ")) problems.push('TOOL_HELP missing tool: ' + t);
}
const appSrc = text('app/assets/js/app.js');
if (!/capExec\('brightness_set'/.test(appSrc) || !/capExec\('screenshot_capture'/.test(appSrc)) problems.push('app.js capability exec wiring missing');
if (!/toolImage/.test(appSrc)) problems.push('screenshot-to-vision round plumbing missing');

// Free camera (3.1): orbit/zoom/reset wired through the touch layer + brain.
if (!/_applyCamera/.test(src) || !/_camYawT/.test(src)) problems.push('free-orbit camera missing from evoxa-vrm.js');
if (!/orbitBy/.test(app) || !/resetCamera/.test(app)) problems.push('app touch layer does not drive the free camera');
if (/camera_back|zoom_in|actionFromCommand/.test(app)) problems.push('removed spoken action phrases still present in app.js');

console.log(JSON.stringify({ model: info, problems }, null, 2));
if (problems.length) process.exit(1);
