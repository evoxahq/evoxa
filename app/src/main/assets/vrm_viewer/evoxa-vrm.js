/* Evoxa 3D companion — the user's rigged VRM rendered with WebGL.
 *
 * Real MToon cel-shading, VRM spring-bone hair/clothes and a 60 fps loop.
 * The mouth can be driven by the native TTS audio analyser (audioFrame) or by
 * a text viseme timeline when native audio is unavailable.
 *
 * Public API (mirrors EvoxaOrb so the app can swap the two):
 *   new EvoxaAvatar(canvas) -> init() : boolean
 *   setState(name) | setAccent(name) | setLevel(0..1)
 *   setEmotion(name) | lookAt(x,y) | audioFrame(rms,low,mid,high)
 *   speak(text) | stopSpeak() | gesture(name) | dispose()
 *   onReady / onFallback callbacks (app attaches them before init()).
 */
(function () {
  'use strict';

  var T = window.THREE;
  var V = window.THREE_VRM;
  var SCRIPT_DIR = '';
  try {
    var cs = (document && document.currentScript) || null;
    if (cs && cs.src) SCRIPT_DIR = cs.src.replace(/[^/]*$/, '');
  } catch (e) { }
  var CLIP_BASE = SCRIPT_DIR ? (SCRIPT_DIR + 'animations/') : 'vrm_viewer/animations/';
  var MODEL = window.EVOXA_AVATAR_MODEL || 'avatar.vrm';
  var DEG = Math.PI / 180;

  var ACCENTS = {
    cyan: 0x22d3ee,
    violet: 0xa78bfa,
    emerald: 0x34d399,
    amber: 0xfbbf24,
    rose: 0xfb7185
  };

  // Emotion presets. The uploaded VRM is VRM 0.x, whose groups three-vrm
  // exposes as happy / relaxed / angry / sad / Surprised / aa / ih / ou / ee /
  // oh / blink. Unknown groups are simply ignored.
  var EMOTIONS = {
    happy:    { happy: 0.58, relaxed: 0.14 },
    thinking: { relaxed: 0.12, angry: 0.10 },
    surprised:{ Surprised: 0.82, happy: 0.08 },
    playful:  { happy: 0.48, relaxed: 0.22 },
    serious:  { angry: 0.24 },
    neutral:  { happy: 0.05 }
  };

  var VISEME = {
    a: { aa: 1.00, oh: 0.10 },
    e: { ee: 0.72, ih: 0.34 },
    i: { ih: 1.00, ee: 0.30 },
    o: { oh: 1.00, ou: 0.28 },
    u: { ou: 1.00, oh: 0.20 },
    y: { ih: 0.80, ee: 0.40 }
  };

  var MOUTH = ['aa', 'ih', 'ou', 'ee', 'oh'];
  var FACE = ['happy', 'relaxed', 'angry', 'sad', 'Surprised'];

  // ------------------------------------------------------------------ actions
  // A small procedural performance library. Every clip is additive on top of
  // the base stance, so the same rig can dance, sleep, kiss, sit, jump, spin
  // and react without baked animations.
  var ACTION_ALIASES = {
    hi: 'wave', hello: 'wave', greet: 'wave', greeting: 'wave', waving: 'wave',
    blowkiss: 'blow_kiss', 'blow-kiss': 'blow_kiss', kiss: 'kiss', kissing: 'kiss',
    hug: 'hug', cuddle: 'hug', embrace: 'hug',
    sleep: 'sleep', sleeping: 'sleep', go_to_sleep: 'sleep', rest: 'sleep',
    doze: 'sleep', nap: 'sleep', wake: 'wake', wakeup: 'wake', wake_up: 'wake',
    awake: 'wake', dance: 'dance', dancing: 'dance', party: 'dance',
    sit: 'sit', sit_down: 'sit', take_a_seat: 'sit',
    stand: 'stand', stand_up: 'stand', jump: 'jump', hop: 'jump', leap: 'jump',
    spin: 'spin', twirl: 'spin', turn_around: 'spin',
    bow: 'bow', clap: 'clap', applause: 'clap', stretch: 'stretch',
    laugh: 'laugh', giggle: 'laugh', cry: 'cry', sad: 'cry', sob: 'cry',
    angry: 'angry', stomp: 'angry', shy: 'shy', cover_face: 'cover_face',
    hide: 'cover_face', heart: 'heart_hands', heart_hands: 'heart_hands',
    love: 'heart_hands', peace: 'peace', victory: 'peace', salute: 'salute',
    pray: 'pray', please: 'pray', think: 'think', thinking: 'think',
    look_around: 'look_around', look: 'look_around', yawn: 'yawn',
    sneeze: 'sneeze', sing: 'sing', singing: 'sing', walk: 'walk',
    walking: 'walk', run: 'run', running: 'run', nod: 'nod',
    shake_head: 'shake_head', shake: 'shake_head', no: 'shake_head',
    point: 'point', shrug: 'shrug', lean: 'lean', hip_sway: 'hip_sway',
    fix_hair: 'fix_hair', hair: 'fix_hair', talk: 'talk', idle: 'idle',
    stop: 'idle', reset: 'idle'
  };

  var ACTION_DUR = {
    wave: 2.2, nod: 1.0, shake_head: 1.4, dance: 8.0, kiss: 2.8,
    blow_kiss: 3.0, hug: 2.6, wake: 2.4, stand: 1.6, sit: 3.0, jump: 1.4,
    spin: 1.9, bow: 2.0, clap: 3.0, stretch: 2.8, laugh: 3.0, cry: 3.4,
    angry: 2.2, shy: 3.0, cover_face: 2.5, heart_hands: 3.0, peace: 2.2,
    salute: 1.8, pray: 2.5, think: 3.0, look_around: 3.2, yawn: 2.8,
    sneeze: 1.6, sing: 4.0, walk: 4.0, run: 3.0, point: 2.0, shrug: 2.0,
    lean: 2.0, hip_sway: 3.0, fix_hair: 2.2, talk: 2.4
  };

  var ACTION_EXPR = {
    sleep: { relaxed: 0.30 },
    kiss: { happy: 0.34, relaxed: 0.12 },
    blow_kiss: { happy: 0.46, relaxed: 0.14 },
    laugh: { happy: 0.78, relaxed: 0.18 },
    cry: { sad: 0.72 },
    angry: { angry: 0.68 },
    shy: { happy: 0.48, relaxed: 0.28 },
    hug: { happy: 0.52, relaxed: 0.14 },
    heart_hands: { happy: 0.62, relaxed: 0.16 },
    yawn: { relaxed: 0.24 },
    sneeze: { Surprised: 0.35 },
    peace: { happy: 0.52 },
    salute: { serious: 0.18, happy: 0.24 },
    pray: { relaxed: 0.26 },
    sing: { happy: 0.42 },
    dance: { happy: 0.58 },
    shy_peak: { happy: 0.7 }
  };

  var ACTION_BLINK = { sleep: 1.0, kiss: 0.78, blow_kiss: 0.62, sneeze: 1.0, cry: 0.12 };

  // ------------------------------------------------------- motion clips
  // Real humanoid skeletal animation (.vrma) bundled in vrm_viewer/animations
  // and retargeted onto this rig at load. State clips (idle/thinking/talking)
  // cross-fade through an AnimationMixer; one-shot actions (wave/dance/clap…)
  // use the same mixer. Everything else stays on the calibrated pose layer,
  // blended over the clip pose by the action envelope.
  var CLIP_FILES = {
    idle: 'idle.vrma', thinking: 'thinking.vrma', talking: 'talking.vrma',
    greeting: 'greeting.vrma', dance: 'dance.vrma', clap: 'clap.vrma',
    sleepy: 'sleepy.vrma', stretch: 'stretch.vrma', walk: 'walk.vrma'
  };
  var CLIP_ACTIONS = {
    wave: 'greeting', greeting: 'greeting', dance: 'dance', clap: 'clap',
    stretch: 'stretch', yawn: 'sleepy', sleepy: 'sleepy', walk: 'walk',
    run: 'walk', think: 'thinking', talk: 'talking', talking: 'talking'
  };
  var CLIP_DUR = { greeting: 3.6, dance: 11.0, clap: 3.2, stretch: 3.4, sleepy: 3.2, walk: 7.0, thinking: 3.2, talking: 3.2 };
  var STATE_CLIP = { thinking: 'thinking', responding: 'thinking', speaking: 'talking' };

  var AUTO_ACTIONS = [
    'look_around', 'look_around', 'stretch', 'stretch', 'fix_hair', 'fix_hair',
    'hip_sway', 'hip_sway', 'wave', 'wave', 'heart_hands', 'peace', 'clap',
    'dance', 'blow_kiss', 'laugh', 'shy', 'sing', 'shrug', 'think', 'yawn',
    'sneeze', 'hug', 'bow'
  ];

  function normalizeAction(name) {
    var n = String(name || '').toLowerCase().trim()
      .replace(/[\s-]+/g, '_').replace(/[^a-z_]/g, '');
    return ACTION_ALIASES[n] || n;
  }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function damp(a, b, k, dt) { return lerp(a, b, 1 - Math.exp(-k * dt)); }
  function smooth(v) { v = clamp(v, 0, 1); return v * v * (3 - 2 * v); }

  function speechSequence(text) {
    var clean = String(text || '')
      .replace(/https?:\/\/\S+/g, ' link ')
      .replace(/[^\w\s.,!?;:'-]/g, ' ');
    var seq = [];
    var at = 0;
    var words = clean.split(/\s+/);
    for (var w = 0; w < words.length && seq.length < 900; w++) {
      var word = words[w].toLowerCase();
      if (!word) continue;
      var syl = word.match(/[^aeiouy]*[aeiouy]+[^aeiouy]*/g) || [word];
      for (var s = 0; s < syl.length; s++) {
        var chunk = syl[s];
        var vowel = (chunk.match(/[aeiouy]/) || ['a'])[0];
        var vm = VISEME[vowel] || { aa: 0.75 };
        var dur = clamp(76 + chunk.length * 18, 84, 190);
        if (/^[mbp]/.test(chunk)) {
          seq.push({ at: at, dur: 42, v: null, open: 0.02, close: 1 });
          at += 42;
        }
        seq.push({ at: at, dur: dur, v: vm, open: 1 });
        at += dur;
      }
      at += /[.!?]$/.test(word) ? 260 : (/[,;:]$/.test(word) ? 170 : 76);
    }
    if (!seq.length) seq.push({ at: 0, dur: 180, v: { aa: 0.6 }, open: 0.6 });
    return seq;
  }

  function EvoxaAvatar(canvas) {
    this.canvas = canvas;
    this.ok = false;
    this.ready = false;
    this.state = 'idle';
    this.emotion = 'neutral';
    this.accent = 'cyan';
    this.level = 0;
    this.onReady = null;
    this.onFallback = null;
    this._failed = false;
    this._speaking = false;
    this._seq = [];
    this._si = 0;
    this._speechAt = 0;
    this._audioDriven = false;
    this._lastAudioAt = 0;
    this._a = { rms: 0, low: 0, mid: 0, high: 0 };
    this._mouth = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    this._expr = {};
    this._blinkAt = 0;
    this._blinkStart = -1;
    this._secondBlink = 0;
    this._gesture = '';
    this._gestureAt = 0;
    this._action = null;
    this._actionStart = 0;
    this._actionDur = 0;
    this._actionIntensity = 1;
    this._nextAutoAt = 0;
    this._nextSpeakGestureAt = 0;
    this.mixer = null;
    this._clips = {};
    this._clipActions = {};
    this._activeClipAction = null;
    this._activeClipKey = '';
    this._clipActionUntil = 0;
    this._hipsRestPos = null;
    this._sleeping = false;
    this._autoEnabled = true;
    this._baseSceneY = 0;
    this._baseSceneRotY = Math.PI;
    this._gazeX = 0;
    this._gazeY = 0;
    this._lookTX = 0;
    this._lookTY = 0;
    this._lookUntil = 0;
    this._t = 0;
    this._last = 0;
    this._raf = 0;
    this._base = {};
    this._disposed = false;
  }

  EvoxaAvatar.prototype.init = function () {
    if (!T || !V || !this.canvas) return false;
    var self = this;
    try {
      this.renderer = new T.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        alpha: true,
        premultipliedAlpha: false,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false
      });
    } catch (e) {
      return false;
    }
    this.renderer.setClearColor(0x000000, 0);
    if ('outputColorSpace' in this.renderer && T.SRGBColorSpace !== undefined) {
      this.renderer.outputColorSpace = T.SRGBColorSpace;
    } else if (T.sRGBEncoding !== undefined) {
      this.renderer.outputEncoding = T.sRGBEncoding;
    }
    // MToon already does its own toon ramp. Any filmic tone mapping blows
    // the cel colours out to white, so keep the palette untouched.
    this.renderer.toneMapping = T.NoToneMapping;
    this.maxDpr = Math.min(window.devicePixelRatio || 1, 2.5);

    var scene = this.scene = new T.Scene();
    this.camera = new T.PerspectiveCamera(28, 1, 0.05, 20);
    // Studio lighting for MToon: one soft key plus a whisper of ambient.
    // Extra rim/fill/point lights stack past 1.0 and bleach the face and
    // cardigan to flat white, which is exactly the old washed-out bug.
    scene.add(new T.AmbientLight(0xffffff, 0.25));
    var key = this.keyLight = new T.DirectionalLight(0xffffff, 1.0);
    key.position.set(1, 1.5, 2);
    scene.add(key);

    this._onContextLost = function (ev) {
      ev.preventDefault();
      self._fail();
    };
    this.canvas.addEventListener('webglcontextlost', this._onContextLost, false);

    this._onResize = function () { self.resize(); };
    window.addEventListener('resize', this._onResize);
    if (window.ResizeObserver) {
      this._ro = new ResizeObserver(this._onResize);
      this._ro.observe(this.canvas.parentNode || this.canvas);
    }

    // Touch/drag tracking: the companion follows the user's finger. The app
    // also calls lookAt() from AvatarController when the user drags the stage.
    this._pointerDown = false;
    this._onPointer = function (ev) {
      if (!ev) return;
      if (ev.type === 'pointerdown') self._pointerDown = true;
      if (ev.type === 'pointerup' || ev.type === 'pointercancel') self._pointerDown = false;
      if (!self._pointerDown && ev.type === 'pointermove') return;
      var r = self.canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      self.lookAt(((ev.clientX - r.left) / r.width) * 2 - 1,
        ((ev.clientY - r.top) / r.height) * 2 - 1);
    };
    this.canvas.addEventListener('pointerdown', this._onPointer, false);
    this.canvas.addEventListener('pointermove', this._onPointer, false);
    this.canvas.addEventListener('pointerup', this._onPointer, false);
    this.canvas.addEventListener('pointercancel', this._onPointer, false);

    var loader = new window.GLTFLoader();
    loader.register(function (parser) { return new V.VRMLoaderPlugin(parser); });
    this._timer = setTimeout(function () { if (!self.ready) self._fail(); }, 45000);
    loader.load(MODEL, function (gltf) { self._loaded(gltf); },
      undefined,
      function () { self._fail(); });
    this.resize();
    this._loop();
    this.ok = true;
    return true;
  };

  EvoxaAvatar.prototype._fail = function () {
    if (this._failed || this.ready) return;
    this._failed = true;
    if (this._timer) clearTimeout(this._timer);
    try { this.dispose(); } catch (e) { }
    if (typeof this.onFallback === 'function') this.onFallback();
  };

  EvoxaAvatar.prototype._loaded = function (gltf) {
    if (this._disposed) return;
    var self = this;
    var vrm = this.vrm = gltf.userData.vrm;
    if (!vrm) { this._fail(); return; }

    // Mobile WebGL optimisations from three-vrm itself: drop unused
    // vertices/joints, merge skeletons and combine morph targets. These are
    // what keep a textured 26 MB VRM at 60 fps on a phone GPU.
    try { V.VRMUtils.removeUnnecessaryVertices(gltf.scene); } catch (e) { }
    try { V.VRMUtils.removeUnnecessaryJoints(gltf.scene); } catch (e) { }
    try { V.VRMUtils.combineSkeletons(gltf.scene); } catch (e) { }
    try { V.VRMUtils.combineMorphs(vrm); } catch (e) { }

    // VRM 0.x models face -Z; rotateVRM0 turns the scene toward the camera.
    try { V.VRMUtils.rotateVRM0(vrm); } catch (e) { }
    if (Math.abs(vrm.scene.rotation.y) < 0.01) vrm.scene.rotation.y = Math.PI;

    var maxAniso = 1;
    try { maxAniso = this.renderer.capabilities.getMaxAnisotropy(); } catch (e) { }
    vrm.scene.traverse(function (o) {
      if (o.isMesh) {
        // Skinned head/hair meshes can be culled incorrectly on Android.
        o.frustumCulled = false;
        o.castShadow = false;
        o.receiveShadow = false;
        if (o.material) {
          var mats = Array.isArray(o.material) ? o.material : [o.material];
          for (var i = 0; i < mats.length; i++) {
            if (!mats[i]) continue;
            mats[i].frustumCulled = false;
            // Razor-sharp eyes/outfit at glancing angles on hi-dpi screens.
            for (var tp in mats[i]) {
              var tex = mats[i][tp];
              if (tex && tex.isTexture) tex.anisotropy = maxAniso;
            }
          }
        }
      }
    });
    this.scene.add(vrm.scene);

    this._remember();
    this._headY = 1.42;
    this._chestY = 1.06;
    var head = this._bone('head');
    if (head) {
      head.updateWorldMatrix(true, false);
      this._headY = head.getWorldPosition(new T.Vector3()).y;
    }
    var chest = this._bone('chest');
    if (chest) {
      chest.updateWorldMatrix(true, false);
      this._chestY = chest.getWorldPosition(new T.Vector3()).y;
    }
    if (vrm.lookAt) {
      this._look = new T.Object3D();
      this._look.position.set(0, this._headY, 2.2);
      this.scene.add(this._look);
      try { vrm.lookAt.target = this._look; } catch (e) { }
    }
    this._baseSceneY = vrm.scene.position.y;
    this._baseSceneRotY = vrm.scene.rotation.y;
    this._nextAutoAt = performance.now() + 10000 + Math.random() * 8000;
    this._nextBlink = performance.now() + 2500 + Math.random() * 3000;
    this.resize();
    this.ready = true;
    this.ok = true;
    if (this._timer) clearTimeout(this._timer);
    if (typeof this.onReady === 'function') this.onReady();
    this._loadClips();
    this.setState(this.state);
  };

  EvoxaAvatar.prototype._bone = function (name) {
    return this.vrm && this.vrm.humanoid && this.vrm.humanoid.getNormalizedBoneNode(name);
  };

  EvoxaAvatar.prototype._remember = function () {
    var self = this;
    ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'leftShoulder', 'rightShoulder',
      'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand',
      'leftUpperLeg', 'rightUpperLeg'].forEach(function (n) {
      var b = self._bone(n);
      if (b) self._base[n] = b.rotation.clone();
    });
    var hips = this._bone('hips');
    if (hips) this._hipsRestPos = hips.position.clone();
  };

  EvoxaAvatar.prototype._rest = function () {
    for (var n in this._base) {
      var b = this._bone(n);
      if (b) b.rotation.copy(this._base[n]);
    }
  };

  // ------------------------------------------------------------ motion clips
  // The skeleton is driven by an AnimationMixer playing real humanoid
  // .vrma clips, retargeted below. The calibrated pose library (hug, kiss,
  // bow…) still exists, but now blends OVER the clip pose instead of
  // replacing her body with sine-wave math every frame.

  EvoxaAvatar.prototype._hipsReset = function () {
    var h = this._bone('hips');
    if (h && this._hipsRestPos) h.position.copy(this._hipsRestPos);
  };

  EvoxaAvatar.prototype._allBoneNames = function () {
    try {
      var hb = this.vrm && this.vrm.humanoid && this.vrm.humanoid.humanBones;
      if (hb) return Object.keys(hb);
    } catch (e) { }
    return ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
      'leftShoulder', 'rightShoulder', 'leftUpperArm', 'rightUpperArm',
      'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand',
      'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg',
      'leftFoot', 'rightFoot', 'leftToes', 'rightToes'];
  };

  EvoxaAvatar.prototype._snapPose = function () {
    var snap = { q: {} };
    var names = this._allBoneNames();
    for (var i = 0; i < names.length; i++) {
      var b = this._bone(names[i]);
      if (b) snap.q[names[i]] = b.quaternion.clone();
    }
    var h = this._bone('hips');
    snap.hips = h ? h.position.clone() : null;
    return snap;
  };

  EvoxaAvatar.prototype._restorePose = function (snap) {
    if (!snap) return;
    for (var n in snap.q) {
      var b = this._bone(n);
      if (b) b.quaternion.copy(snap.q[n]);
    }
    var h = this._bone('hips');
    if (h && snap.hips) h.position.copy(snap.hips);
  };

  // Map a source-rig node name to a VRM humanoid bone name. Handles VRMA
  // files (via their own VRMC_vrm_animation table, tried first by the
  // caller), Unity/Mixamo names, J_Bip names and shorthand rigs.
  EvoxaAvatar.prototype._canonBone = function (raw) {
    var s = String(raw).toLowerCase().replace(/^normalized_/, '');
    var side = '';
    if (s.indexOf('j_bip_l_') === 0) { side = 'left'; s = s.slice(8); }
    else if (s.indexOf('j_bip_r_') === 0) { side = 'right'; s = s.slice(8); }
    else if (s.indexOf('j_bip_c_') === 0) { s = s.slice(8); }
    s = s.replace(/^mixamorig/, '').replace(/[^a-z0-9]/g, '');
    var direct = {
      hips: 'hips', root: 'hips', spine: 'spine', chest: 'chest',
      upperchest: 'upperChest', neck: 'neck', head: 'head',
      shoulder: 'Shoulder', upperarm: 'UpperArm', uparm: 'UpperArm',
      lowerarm: 'LowerArm', lowarm: 'LowerArm', forearm: 'LowerArm',
      arm: 'UpperArm', hand: 'Hand', upperleg: 'UpperLeg', upleg: 'UpperLeg',
      lowerleg: 'LowerLeg', lowleg: 'LowerLeg', leg: 'LowerLeg',
      foot: 'Foot', toes: 'Toes', toebase: 'Toes'
    };
    var tor = { torso1: 'spine', torso2: 'chest', torso3: 'upperChest', torso4: 'upperChest', neck1: 'neck', neck2: 'head' };
    if (side) {
      var fm = s.match(/^(thumb|index|middle|ring|little)([123])$/);
      if (fm) {
        return side + fm[1][0].toUpperCase() + fm[1].slice(1) +
          ['Proximal', 'Intermediate', 'Distal'][+fm[2] - 1];
      }
      var p = direct[s];
      return p ? (side + p) : null;
    }
    if (tor[s]) return tor[s];
    var m = s.match(/^(left|right)(.*)$/);
    if (m) { var p2 = direct[m[2]]; if (p2) return m[1] + p2; }
    if (s[0] === 'l' || s[0] === 'r') {
      var p3 = direct[s.slice(1)];
      if (p3) return (s[0] === 'l' ? 'left' : 'right') + p3;
    }
    return direct[s] || null;
  };

  // World-delta retarget: sample the source clip, express every bone's
  // motion as a world-space delta from its own bind pose, and replay that
  // delta on this rig's bind pose. Frame-independent, so Mixamo, Unity and
  // VRMA exports all land correctly (with a 180° facing correction when
  // the source character faces the opposite way).
  EvoxaAvatar.prototype._bakeClip = function (gltf) {
    var self = this;
    var T = window.THREE;
    var src = gltf && gltf.animations && gltf.animations[0];
    if (!src || !src.tracks || !src.tracks.length) return null;
    var extMap = {};
    try {
      var ext = gltf.parser && gltf.parser.json &&
        gltf.parser.json.extensions && gltf.parser.json.extensions.VRMC_vrm_animation;
      if (ext && ext.humanoid && ext.humanoid.humanBones) {
        var nodes = gltf.parser.json.nodes || [];
        for (var bn0 in ext.humanoid.humanBones) {
          var nd = ext.humanoid.humanBones[bn0].node;
          if (nd != null && nodes[nd]) extMap[nodes[nd].name] = bn0;
        }
      }
    } catch (e) { }
    var dstBySrc = {};
    var boneOrder = [];
    for (var ti = 0; ti < src.tracks.length; ti++) {
      var tname = src.tracks[ti].name || '';
      var dot = tname.lastIndexOf('.');
      if (dot < 0) continue;
      var nodeName = tname.slice(0, dot);
      var bone = extMap[nodeName] || this._canonBone(nodeName);
      if (!bone || dstBySrc[bone] || !this._bone(bone)) continue;
      dstBySrc[bone] = nodeName;
      boneOrder.push(bone);
    }
    if (!boneOrder.length) return null;
    var srcScene = gltf.scene;
    srcScene.updateMatrixWorld(true);
    var srcNodes = {}, srcRestQ = {}, srcBindHipsPos = new T.Vector3();
    for (var bi = 0; bi < boneOrder.length; bi++) {
      var bn = boneOrder[bi];
      var sn = srcScene.getObjectByName(dstBySrc[bn]);
      if (!sn) continue;
      srcNodes[bn] = sn;
      srcRestQ[bn] = sn.getWorldQuaternion(new T.Quaternion());
      if (bn === 'hips') sn.getWorldPosition(srcBindHipsPos);
    }
    var saved = this._snapPose();
    var clip = null;
    try {
      this._rest();
      this._hipsReset();
      this.vrm.scene.updateMatrixWorld(true);
      var dstNodes = {}, dstRestQ = {};
      var dstHips = this._bone('hips');
      var dstRestHipsPos = dstHips.getWorldPosition(new T.Vector3());
      var dstRestHipsLocal = dstHips.position.clone();
      for (var di = 0; di < boneOrder.length; di++) {
        var dbn = boneOrder[di];
        var dn0 = this._bone(dbn);
        if (!dn0 || !srcNodes[dbn]) continue;
        dstNodes[dbn] = dn0;
        dstRestQ[dbn] = dn0.getWorldQuaternion(new T.Quaternion());
      }
      var usable = boneOrder.filter(function (b) { return dstNodes[b] && srcNodes[b]; });
      usable.sort(function (x, y) {
        var depth = function (b) {
          var d = 0, n = dstNodes[b];
          while (n && n.parent) { d++; n = n.parent; }
          return d;
        };
        return depth(x) - depth(y);
      });
      var fwdOf = function (nodesByBone) {
        var pos = function (n) {
          var v = new T.Vector3();
          nodesByBone[n].getWorldPosition(v);
          return v;
        };
        var right = pos('rightShoulder').sub(pos('leftShoulder'));
        var up = pos('head').sub(pos('hips'));
        var f = new T.Vector3().crossVectors(up, right);
        return f.lengthSq() > 1e-8 ? f.normalize() : new T.Vector3(0, 0, 1);
      };
      var flip = false;
      if (srcNodes.hips && srcNodes.leftShoulder && srcNodes.rightShoulder && srcNodes.head &&
          dstNodes.hips && dstNodes.leftShoulder && dstNodes.rightShoulder && dstNodes.head) {
        flip = fwdOf(srcNodes).dot(fwdOf(dstNodes)) < 0;
      }
      var R = flip ? new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), Math.PI) : new T.Quaternion();
      var Rinv = R.clone().invert();
      var srcMixer = new T.AnimationMixer(srcScene);
      var srcAct = srcMixer.clipAction(src);
      srcAct.play();
      var srcFirstHipsPos = null;
      if (srcNodes.hips) {
        srcMixer.setTime(0);
        srcScene.updateMatrixWorld(true);
        srcFirstHipsPos = srcNodes.hips.getWorldPosition(new T.Vector3());
      }
      var scaleDenom = Math.abs(srcBindHipsPos.y) > 1e-4 ? Math.abs(srcBindHipsPos.y)
        : (srcFirstHipsPos && Math.abs(srcFirstHipsPos.y) > 1e-4 ? Math.abs(srcFirstHipsPos.y) : 1);
      var scale = dstRestHipsPos.y / scaleDenom;
      var dur = src.duration;
      var dt = dur > 8 ? 1 / 20 : 1 / 30;
      var steps = Math.max(2, Math.round(dur / dt) + 1);
      var times = new Float32Array(steps);
      var store = {};
      usable.forEach(function (b) { store[b] = new Float32Array(steps * 4); });
      var hipsStore = new Float32Array(steps * 3);
      var q1 = new T.Quaternion(), q2 = new T.Quaternion(),
        q3 = new T.Quaternion(), q4 = new T.Quaternion();
      var v1 = new T.Vector3(), v2 = new T.Vector3();
      for (var stp = 0; stp < steps; stp++) {
        var tm = Math.min(dur, stp * dt);
        times[stp] = tm;
        srcMixer.setTime(tm);
        srcScene.updateMatrixWorld(true);
        if (srcNodes.hips && srcFirstHipsPos) {
          srcNodes.hips.getWorldPosition(v1);
          v2.copy(v1).sub(srcFirstHipsPos).multiplyScalar(scale);
          if (flip) { v2.x *= -1; v2.z *= -1; }
          hipsStore[stp * 3] = dstRestHipsLocal.x + v2.x;
          hipsStore[stp * 3 + 1] = dstRestHipsLocal.y + v2.y;
          hipsStore[stp * 3 + 2] = dstRestHipsLocal.z + v2.z;
          dstHips.position.set(hipsStore[stp * 3], hipsStore[stp * 3 + 1], hipsStore[stp * 3 + 2]);
        }
        for (var ui = 0; ui < usable.length; ui++) {
          var ub = usable[ui];
          var sn2 = srcNodes[ub], dn2 = dstNodes[ub];
          sn2.getWorldQuaternion(q1);
          q2.copy(q1).multiply(q3.copy(srcRestQ[ub]).invert());
          if (flip) { q4.copy(R).multiply(q2).multiply(Rinv); q2.copy(q4); }
          q1.copy(q2).multiply(dstRestQ[ub]);
          dn2.parent.updateWorldMatrix(true, false);
          dn2.parent.getWorldQuaternion(q3);
          q4.copy(q3).invert().multiply(q1);
          dn2.quaternion.copy(q4);
          dn2.updateWorldMatrix(false, true);
          store[ub][stp * 4] = q4.x;
          store[ub][stp * 4 + 1] = q4.y;
          store[ub][stp * 4 + 2] = q4.z;
          store[ub][stp * 4 + 3] = q4.w;
        }
      }
      srcMixer.stopAllAction();
      var tracks = [];
      for (var ui2 = 0; ui2 < usable.length; ui2++) {
        if (usable[ui2] === 'hips' && srcNodes.hips) {
          tracks.push(new T.VectorKeyframeTrack(dstNodes['hips'].name + '.position', times, hipsStore));
        }
        tracks.push(new T.QuaternionKeyframeTrack(dstNodes[usable[ui2]].name + '.quaternion', times, store[usable[ui2]]));
      }
      clip = new T.AnimationClip(src.name || 'clip', dur, tracks);
    } catch (e) { clip = null; }
    this._restorePose(saved);
    return clip;
  };

  EvoxaAvatar.prototype._loadClips = function () {
    var self = this;
    if (!window.THREE || !window.THREE.AnimationMixer || !window.GLTFLoader) return;
    var order = ['idle', 'thinking', 'talking', 'greeting', 'clap', 'sleepy', 'stretch', 'walk', 'dance'];
    var i = 0;
    var loader = null;
    try { loader = new window.GLTFLoader(); } catch (e) { return; }
    var next = function () {
      if (self._disposed || i >= order.length) return;
      var key = order[i++];
      var url = CLIP_BASE + (CLIP_FILES[key] || (key + '.vrma'));
      var done = function () { setTimeout(next, 0); };
      try {
        loader.load(url, function (gltf) {
          try {
            var clip = self._bakeClip(gltf);
            if (clip) {
              self._clips[key] = clip;
              if (!self.mixer) {
                try { self.mixer = new window.THREE.AnimationMixer(self.vrm.scene); } catch (e) { }
              }
              if (self.mixer && !self._activeClipAction) self._syncStateClip(false);
            }
          } catch (e) { }
          done();
        }, undefined, function () { done(); });
      } catch (e) { done(); }
    };
    next();
  };

  EvoxaAvatar.prototype._clipActionFor = function (key) {
    if (!this.mixer || !this._clips[key]) return null;
    var act = this._clipActions[key];
    if (!act) {
      act = this.mixer.clipAction(this._clips[key]);
      this._clipActions[key] = act;
    }
    return act;
  };

  EvoxaAvatar.prototype._playClip = function (key, fade, loop, rate) {
    var act = this._clipActionFor(key);
    if (!act) return false;
    fade = (fade == null ? 0.45 : fade);
    var cur = this._activeClipAction;
    act.reset();
    act.enabled = true;
    act.setEffectiveWeight(1);
    act.setEffectiveTimeScale(rate || 1);
    act.setLoop(loop ? window.THREE.LoopRepeat : window.THREE.LoopOnce, loop ? Infinity : 0);
    act.clampWhenFinished = !loop;
    act.time = 0;
    act.play();
    if (cur && cur !== act) cur.crossFadeTo(act, fade, true);
    else if (!cur) act.fadeIn(fade);
    this._activeClipAction = act;
    this._activeClipKey = key;
    return true;
  };

  EvoxaAvatar.prototype._stateClipKey = function () {
    return STATE_CLIP[this.state] || 'idle';
  };

  EvoxaAvatar.prototype._syncStateClip = function (cancelAction) {
    if (!this.mixer) return;
    if (this._clipActionUntil > 0 && !cancelAction) return;
    if (cancelAction) this._clipActionUntil = 0;
    var want = this._stateClipKey();
    if (want === this._activeClipKey && this._activeClipAction) return;
    if (this._clips[want]) this._playClip(want, 0.45, true, 1);
  };

  // Blend the calibrated pose layer (currently written on the bones) back
  // toward the clip pose by (1 - envelope), so pose actions ease in and out
  // over the motion clip instead of snapping the skeleton.
  EvoxaAvatar.prototype._blendPoseLayer = function (clipSnap) {
    var env = clamp(this._actionEnv || 0, 0, 1);
    if (!clipSnap || env <= 0.001 || env >= 0.999) return;
    var names = this._allBoneNames();
    for (var i = 0; i < names.length; i++) {
      var cq = clipSnap.q[names[i]];
      if (!cq) continue;
      var b = this._bone(names[i]);
      if (b) b.quaternion.slerp(cq, 1 - env);
    }
    var hips = this._bone('hips');
    if (hips && clipSnap.hips) hips.position.lerp(clipSnap.hips, 1 - env);
  };

  EvoxaAvatar.prototype._poseStateLite = function (st, t) {
    // Clip-driven states only borrow the attentive listening lean; idle,
    // thinking and talking bodies come from the motion clips themselves.
    if (st === 'listening' || st === 'wake') {
      this._add('head', -0.035, -0.05, 0.105);
      this._add('neck', -0.02, 0, 0.025);
      this._add('spine', -0.025, 0, 0.01);
      this._add('chest', 0, 0.02, 0);
    }
  };

  EvoxaAvatar.prototype._add = function (n, x, y, z) {
    var b = this._bone(n);
    if (!b) return;
    if (x) b.rotation.x += x;
    if (y) b.rotation.y += y;
    if (z) b.rotation.z += z;
  };

  EvoxaAvatar.prototype._set = function (n, x, y, z) {
    var b = this._bone(n);
    if (!b) return;
    if (x != null) b.rotation.x = x;
    if (y != null) b.rotation.y = y;
    if (z != null) b.rotation.z = z;
  };

  // Blend the current (already posed) bone toward a target by k. Lets the
  // procedural action library fade in and out without snapping the rig.
  EvoxaAvatar.prototype._blend = function (n, x, y, z, k) {
    var b = this._bone(n);
    if (!b) return;
    if (x != null) b.rotation.x = lerp(b.rotation.x, x, k);
    if (y != null) b.rotation.y = lerp(b.rotation.y, y, k);
    if (z != null) b.rotation.z = lerp(b.rotation.z, z, k);
  };

  // -------------------------------------------------------------------- pose

  EvoxaAvatar.prototype._baseStance = function () {
    this._set('leftUpperArm', 0.12, null, 1.18);
    this._set('rightUpperArm', 0.12, null, -1.18);
    this._set('leftLowerArm', -0.14, null, 0.10);
    this._set('rightLowerArm', -0.14, null, -0.10);
    this._set('leftShoulder', 0, null, 0.03);
    this._set('rightShoulder', 0, null, -0.03);
  };

  EvoxaAvatar.prototype._poseState = function (st, t) {
    if (st === 'listening' || st === 'wake') {
      // Attentive forward lean and a ~6 degree head tilt.
      this._add('head', -0.035, -0.05, 0.105);
      this._add('neck', -0.02, 0, 0.025);
      this._add('spine', -0.025, 0, 0.01);
      this._add('chest', 0, 0.02, 0);
    } else if (st === 'thinking' || st === 'responding') {
      this._add('head', -0.06, 0.10, -0.07);
      this._add('neck', -0.04, 0, 0);
      this._set('rightUpperArm', -0.3, 1.0, -0.5);
      this._set('rightLowerArm', 0, 1.6, 0.5);
      this._set('rightHand', 0.1, null, 0.12);
      this._set('leftUpperArm', 0.14, null, 1.08);
    } else if (st === 'speaking') {
      this._add('head', 0.01, 0.02, 0.015);
    } else if (st === 'offline') {
      this._add('head', 0.10, 0, 0);
      this._add('neck', 0.05, 0, 0);
      this._add('spine', 0.03, 0, 0);
    }
  };

  EvoxaAvatar.prototype._poseEmotion = function (em, t) {
    if (em === 'happy') {
      this._add('head', -0.020, 0, 0.025);
    } else if (em === 'thinking') {
      this._add('head', -0.045, 0.08, -0.03);
    } else if (em === 'surprised') {
      this._add('head', -0.10, 0.02, 0);
      this._add('neck', -0.04, 0, 0);
      this._add('spine', -0.02, 0, 0);
    } else if (em === 'playful') {
      this._add('head', 0.015, 0.04, 0.085);
    } else if (em === 'serious') {
      this._add('head', 0.018, 0, 0);
      this._add('neck', 0.012, 0, 0);
    }
  };

  EvoxaAvatar.prototype._poseGesture = function (g, t, p) {
    if (g === 'nod') {
      this._add('head', Math.sin(p * Math.PI * 2) * 0.13, 0, 0);
    } else if (g === 'wave') {
      this._set('rightUpperArm', 0.05, null, 0.32);
      this._set('rightLowerArm', 1.35, 1.32, 0);
      this._add('rightLowerArm', 0, Math.sin(t * 10) * 0.24, 0);
      this._add('rightHand', 0, Math.sin(t * 10 + 0.5) * 0.18, 0);
      this._add('head', -0.03, 0, -0.05);
    } else if (g === 'listen') {
      this._set('rightUpperArm', 0.3, null, 0.5);
      this._set('rightLowerArm', 1.2, 1.6, 0);
      this._add('head', 0, 0, 0.05);
    } else if (g === 'think') {
      this._set('rightUpperArm', -0.3, 1.0, -0.5);
      this._set('rightLowerArm', 0, 1.6, 0.5);
      this._add('head', -0.08, 0.12, -0.08);
    } else if (g === 'point') {
      this._set('rightUpperArm', -0.55, null, -1.05);
      this._set('rightLowerArm', -1.05, null, -0.15);
      this._set('rightHand', 0, null, 0);
    } else if (g === 'shrug') {
      this._set('leftUpperArm', 0.2, null, 0.85);
      this._set('rightUpperArm', 0.2, null, -0.85);
      this._set('leftLowerArm', -0.9, null, 0.5);
      this._set('rightLowerArm', -0.9, null, -0.5);
      this._add('head', 0, 0, 0.08);
    }
  };

  // ------------------------------------------------------- action library

  /**
   * Procedural full-body performances. These are intentionally additive on
   * top of the stance so the same rig can dance, sleep, kiss, sit, jump, spin
   * and react without baked animation files. Every action fades in and out and
   * can be interrupted by any other action or conversation state.
   */
  EvoxaAvatar.prototype._poseAction = function (t) {
    this._actionEnv = 0;
    var w = this._action;
    if (!w) return;
    var name = w.name;
    var elapsed = t - this._actionStart;
    var p = w.hold ? clamp(elapsed / 1.4, 0, 1)
      : clamp(elapsed / Math.max(0.6, this._actionDur), 0, 1);
    if (!w.hold && p >= 1) { this._endAction(); return; }
    var e = w.hold ? smooth(p) : smooth(p / 0.18) * (1 - smooth((p - 0.82) / 0.18));
    e = clamp(e, 0, 1);
    var k = e * this._actionIntensity;
    this._actionEnv = e;
    if (k <= 0.001) return;

    var baseY = this._baseSceneY || 0;
    var baseR = this._baseSceneRotY == null ? Math.PI : this._baseSceneRotY;
    var beat = Math.sin(t * 5.2);
    var beat2 = Math.sin(t * 5.2 + Math.PI);

    if (name === 'wave') {
      this._blend('rightUpperArm', 0.05, 0.18, 0.32, k);
      this._blend('rightLowerArm', 1.35, 1.32, 0, k);
      this._add('rightLowerArm', 0, Math.sin(t * 10) * 0.24 * k, 0);
      this._add('rightHand', 0, Math.sin(t * 10 + 0.5) * 0.2 * k, 0);
      this._add('head', -0.03 * k, 0, -0.05 * k);

    } else if (name === 'nod') {
      this._add('head', Math.sin(p * Math.PI * 2) * 0.16 * k, 0, 0);
      this._add('neck', Math.sin(p * Math.PI * 2) * 0.04 * k, 0, 0);

    } else if (name === 'shake_head') {
      this._add('head', 0, Math.sin(p * Math.PI * 4) * 0.22 * k, 0);
      this._add('neck', 0, Math.sin(p * Math.PI * 4) * 0.07 * k, 0);

    } else if (name === 'dance') {
      this._add('hips', 0, beat * 0.22 * k, beat * 0.10 * k);
      this._add('spine', 0.02 * k, -beat * 0.12 * k, -beat * 0.10 * k);
      this._add('chest', 0, beat2 * 0.10 * k, beat * 0.06 * k);
      this._blend('leftUpperArm', -0.30, -0.30, -0.25 + beat * 0.50, k);
      this._blend('rightUpperArm', -0.30, 0.30, 0.25 + beat * 0.50, k);
      this._blend('leftLowerArm', 0.40, -0.80, -0.30, k);
      this._blend('rightLowerArm', 0.40, 0.80, 0.30, k);
      this._add('head', beat * 0.07 * k, beat * 0.13 * k, beat * 0.05 * k);
      this._add('leftUpperLeg', beat * 0.10 * k, 0, 0);
      this._add('rightUpperLeg', beat2 * 0.10 * k, 0, 0);
      if (this.vrm) {
        this.vrm.scene.position.y = baseY + Math.abs(beat) * 0.02 * k;
        this.vrm.scene.rotation.y = baseR + beat * 0.04 * k;
      }

    } else if (name === 'sleep') {
      this._blend('spine', -0.20, 0, 0.02, k);
      this._blend('chest', -0.12, 0, 0.01, k);
      this._blend('neck', -0.14, 0, 0.03, k);
      this._blend('head', -0.34, 0.10, 0.10, k);
      this._blend('leftUpperArm', 0.10, 0.20, 1.05, k);
      this._blend('rightUpperArm', 0.10, -0.20, -1.05, k);
      this._blend('leftLowerArm', -0.20, 0.20, 0.20, k);
      this._blend('rightLowerArm', -0.20, -0.20, -0.20, k);
      this._add('spine', Math.sin(t * 0.85) * 0.010 * k, 0, 0);
      if (this.vrm) this.vrm.scene.position.y = baseY - 0.02 * k;

    } else if (name === 'wake') {
      var wk = k * Math.sin(clamp(p / 0.85, 0, 1) * Math.PI);
      this._blend('leftUpperArm', -0.15, 0, -0.55, wk);
      this._blend('rightUpperArm', -0.15, 0, 0.55, wk);
      this._blend('leftLowerArm', 0, 0, 0, wk);
      this._blend('rightLowerArm', 0, 0, 0, wk);
      this._blend('spine', 0.08, 0, 0, wk);
      this._blend('head', 0.18, 0, 0, wk);

    } else if (name === 'kiss') {
      this._blend('spine', 0.14, 0, 0, k);
      this._blend('chest', 0.08, 0, 0, k);
      this._blend('neck', 0.08, 0, 0, k);
      this._blend('head', 0.10, 0.10, 0.22, k);
      this._blend('rightUpperArm', -0.25, 0.50, -0.75, k);
      this._blend('rightLowerArm', 0.60, 0.40, -0.20, k);
      this._add('head', Math.sin(t * 2.4) * 0.008 * k, 0, 0);

    } else if (name === 'blow_kiss') {
      var reach = smooth(clamp((p - 0.22) / 0.28, 0, 1)) *
        (1 - smooth(clamp((p - 0.70) / 0.30, 0, 1)));
      this._blend('rightUpperArm', -0.40, 1.00, 0.10, k);
      this._blend('rightLowerArm', 0.20, 1.60, 0.40, k);
      this._blend('rightHand', 0.20, 0, 0, k);
      this._add('rightUpperArm', -0.25 * reach * k, 0, 0.15 * reach * k);
      this._add('rightLowerArm', -0.20 * reach * k, 0, 0);
      this._blend('head', 0.02, 0.08, 0.12, k);

    } else if (name === 'hug') {
      this._blend('leftUpperArm', -0.60, -0.75, 0.90, k);
      this._blend('rightUpperArm', -0.60, 0.75, -0.90, k);
      this._blend('leftLowerArm', 0.20, -1.00, -0.30, k);
      this._blend('rightLowerArm', 0.20, 1.00, 0.30, k);
      this._blend('spine', 0.06, 0, 0, k);
      this._blend('head', 0.02, 0, 0.05, k);

    } else if (name === 'sit') {
      this._blend('leftUpperLeg', -1.25, 0, 0, k);
      this._blend('rightUpperLeg', -1.25, 0, 0, k);
      this._blend('leftLowerLeg', 1.45, 0, 0, k);
      this._blend('rightLowerLeg', 1.45, 0, 0, k);
      this._blend('spine', -0.05, 0, 0, k);
      if (this.vrm) this.vrm.scene.position.y = baseY - 0.10 * k;

    } else if (name === 'stand') {
      if (this.vrm) this.vrm.scene.position.y = baseY;

    } else if (name === 'jump') {
      var lift = Math.sin(clamp(p, 0, 1) * Math.PI);
      if (this.vrm) this.vrm.scene.position.y = baseY + lift * 0.12;
      this._blend('leftUpperArm', -0.25, 0, 0.35, k * lift);
      this._blend('rightUpperArm', -0.25, 0, -0.35, k * lift);
      this._blend('leftUpperLeg', -0.45, 0, 0, k * lift);
      this._blend('rightUpperLeg', -0.45, 0, 0, k * lift);
      this._blend('leftLowerLeg', 0.75, 0, 0, k * lift);
      this._blend('rightLowerLeg', 0.75, 0, 0, k * lift);

    } else if (name === 'spin') {
      if (this.vrm) this.vrm.scene.rotation.y = baseR + smooth(p) * Math.PI * 2;
      this._blend('leftUpperArm', 0.05, 0, 0.5, k);
      this._blend('rightUpperArm', 0.05, 0, -0.5, k);
      this._blend('head', 0, 0, 0.05 * k);

    } else if (name === 'bow') {
      this._blend('spine', -0.50, 0, 0, k);
      this._blend('chest', -0.20, 0, 0, k);
      this._blend('head', -0.22, 0, 0, k);
      this._blend('leftUpperArm', 0.10, -0.30, 0.95, k);
      this._blend('rightUpperArm', 0.10, 0.30, -0.95, k);

    } else if (name === 'clap') {
      this._blend('leftUpperArm', -0.30, -1.00, 0.50, k);
      this._blend('rightUpperArm', -0.30, 1.00, -0.50, k);
      this._blend('leftLowerArm', 0, -1.60, -0.50, k);
      this._blend('rightLowerArm', 0, 1.60, 0.50, k);
      var clap = Math.abs(Math.sin(t * 9));
      this._add('leftHand', 0, 0, clap * 0.12 * k);
      this._add('rightHand', 0, 0, -clap * 0.12 * k);
      this._add('head', -0.02 * k, 0, 0);

    } else if (name === 'stretch') {
      var stk = k * Math.sin(clamp(p / 0.85, 0, 1) * Math.PI);
      this._blend('leftUpperArm', 0.05, 0, -0.95, stk);
      this._blend('rightUpperArm', 0.05, 0, 0.95, stk);
      this._blend('leftLowerArm', 0, 0, 0, stk);
      this._blend('rightLowerArm', 0, 0, 0, stk);
      this._blend('spine', 0.05, 0, 0, stk);
      this._blend('head', 0.15, 0, 0, stk);

    } else if (name === 'laugh') {
      this._add('spine', 0.10 * k + Math.sin(t * 9) * 0.03 * k, 0, 0);
      this._add('chest', Math.sin(t * 9) * 0.05 * k, 0, 0);
      this._add('head', 0.16 * k + Math.sin(t * 9) * 0.06 * k, 0, Math.sin(t * 4.5) * 0.04 * k);
      this._blend('leftUpperArm', 0.10, -0.20, 0.55, k);
      this._blend('rightUpperArm', 0.10, 0.20, -0.55, k);

    } else if (name === 'cry') {
      this._blend('head', -0.24, 0, 0.05, k);
      this._blend('spine', -0.10, 0, 0, k);
      this._blend('leftUpperArm', -0.30, -1.00, 0.20, k);
      this._blend('rightUpperArm', -0.30, 1.00, -0.20, k);
      this._blend('leftLowerArm', 0, -1.80, -0.40, k);
      this._blend('rightLowerArm', 0, 1.80, 0.40, k);
      this._add('chest', Math.sin(t * 7) * 0.02 * k, 0, 0);

    } else if (name === 'angry') {
      this._blend('leftUpperArm', -0.20, -1.20, 0.70, k);
      this._blend('rightUpperArm', -0.20, 1.20, -0.70, k);
      this._blend('leftLowerArm', 0, -1.80, -0.70, k);
      this._blend('rightLowerArm', 0, 1.80, 0.70, k);
      this._add('head', -0.10 * k, 0, 0);
      this._add('spine', -0.06 * k, 0, 0);
      if (this.vrm) this.vrm.scene.position.y = baseY + Math.max(0, Math.sin(p * Math.PI * 6)) * 0.015 * k;

    } else if (name === 'shy') {
      this._blend('rightUpperArm', -0.40, 1.00, 0.10, k);
      this._blend('rightLowerArm', 0.40, 1.60, 0.30, k);
      this._blend('rightHand', 0.15, 0, 0.10, k);
      this._blend('leftUpperArm', 0.12, 0, 1.05, k);
      this._blend('leftLowerArm', -0.30, 0, 0.20, k);
      this._add('head', 0.03 * k, -0.06 * k, 0.18 * k);

    } else if (name === 'cover_face') {
      this._blend('rightUpperArm', -0.20, 1.00, 0.10, k);
      this._blend('rightLowerArm', 0.80, 1.60, 0.30, k);
      this._blend('rightHand', 0.20, 0, 0.15, k);
      this._blend('leftUpperArm', 0.12, 0, 1.02, k);
      this._blend('leftLowerArm', -0.20, 0, 0.20, k);
      this._add('head', -0.04 * k, 0.10 * k, -0.06 * k);

    } else if (name === 'heart_hands') {
      this._blend('leftUpperArm', -0.30, -1.00, 0.50, k);
      this._blend('rightUpperArm', -0.30, 1.00, -0.50, k);
      this._blend('leftLowerArm', 0, -1.60, -0.50, k);
      this._blend('rightLowerArm', 0, 1.60, 0.50, k);
      this._add('head', -0.04 * k, 0, 0.06 * k);

    } else if (name === 'peace') {
      this._blend('rightUpperArm', -0.40, 1.00, 0.10, k);
      this._blend('rightLowerArm', 0.40, 1.60, 0.30, k);
      this._add('head', 0, 0, -0.12 * k);

    } else if (name === 'salute') {
      this._blend('rightUpperArm', -0.20, 1.00, 0.10, k);
      this._blend('rightLowerArm', 0.80, 1.60, 0.30, k);
      this._blend('rightHand', 0.15, 0, 0, k);
      this._add('head', -0.02 * k, 0, 0);

    } else if (name === 'pray') {
      this._blend('leftUpperArm', -0.30, -1.00, 0.50, k);
      this._blend('rightUpperArm', -0.30, 1.00, -0.50, k);
      this._blend('leftLowerArm', 0, -1.60, -0.50, k);
      this._blend('rightLowerArm', 0, 1.60, 0.50, k);
      this._blend('head', -0.12, 0, 0, k);

    } else if (name === 'think') {
      this._blend('rightUpperArm', -0.30, 1.00, -0.50, k);
      this._blend('rightLowerArm', 0, 1.60, 0.50, k);
      this._blend('rightHand', 0.10, 0, 0.12, k);
      this._add('head', 0.06 * k, 0.10 * k, -0.07 * k);

    } else if (name === 'look_around') {
      this._add('head', 0, Math.sin(p * Math.PI * 2) * 0.35 * k, 0);
      this._add('neck', 0, Math.sin(p * Math.PI * 2) * 0.12 * k, 0);

    } else if (name === 'yawn') {
      var yk = k * Math.sin(clamp(p / 0.80, 0, 1) * Math.PI);
      this._blend('rightUpperArm', -0.40, 1.00, 0.10, yk);
      this._blend('rightLowerArm', 0.40, 1.60, 0.30, yk);
      this._blend('rightHand', 0.30, 0, 0, yk);
      this._blend('head', 0.20, 0, 0, yk);

    } else if (name === 'sneeze') {
      var sk = k * Math.sin(clamp(p, 0, 1) * Math.PI);
      this._blend('head', Math.sin(p * Math.PI * 2) * 0.30, 0, 0, k);
      this._add('spine', Math.max(0, Math.sin(p * Math.PI * 2)) * 0.10 * k, 0, 0);
      this._blend('rightUpperArm', -0.40, 1.00, 0.10, sk);
      this._blend('rightLowerArm', 0.40, 1.60, 0.30, sk);

    } else if (name === 'sing') {
      this._blend('leftUpperArm', -0.10, -0.20, 0.55, k);
      this._blend('rightUpperArm', -0.10, 0.20, -0.55, k);
      this._blend('leftLowerArm', 0.55, -0.20, 0.40, k);
      this._blend('rightLowerArm', 0.55, 0.20, -0.40, k);
      this._add('head', 0.06 * k, Math.sin(t * 1.2) * 0.08 * k, Math.sin(t * 1.7) * 0.05 * k);
      this._add('chest', 0, Math.sin(t * 1.5) * 0.04 * k, 0);

    } else if (name === 'walk' || name === 'run') {
      var speed = name === 'run' ? 7.0 : 4.0;
      var amp = name === 'run' ? 1.6 : 1.0;
      var step = Math.sin(t * speed);
      this._add('leftUpperLeg', step * 0.35 * amp * k, 0, 0);
      this._add('rightUpperLeg', -step * 0.35 * amp * k, 0, 0);
      this._add('leftLowerLeg', Math.max(0, -step) * 0.40 * amp * k, 0, 0);
      this._add('rightLowerLeg', Math.max(0, step) * 0.40 * amp * k, 0, 0);
      this._add('leftUpperArm', -step * 0.25 * amp * k, 0, 0);
      this._add('rightUpperArm', step * 0.25 * amp * k, 0, 0);
      if (this.vrm) this.vrm.scene.position.y = baseY + Math.abs(Math.sin(t * speed)) * 0.015 * amp * k;

    } else if (name === 'point') {
      this._blend('rightUpperArm', -0.55, 0.35, -1.05, k);
      this._blend('rightLowerArm', -1.05, 0.30, -0.15, k);
      this._add('head', 0, 0, -0.06 * k);

    } else if (name === 'shrug') {
      this._blend('leftUpperArm', 0.20, 0, 0.85, k);
      this._blend('rightUpperArm', 0.20, 0, -0.85, k);
      this._blend('leftLowerArm', -0.90, 0, 0.50, k);
      this._blend('rightLowerArm', -0.90, 0, -0.50, k);
      this._add('head', 0, 0, 0.06 * k);

    } else if (name === 'lean') {
      this._add('hips', 0, 0, 0.12 * k);
      this._add('spine', 0, 0, 0.10 * k);
      this._add('chest', 0, 0, 0.05 * k);
      this._add('head', 0, 0, -0.14 * k);

    } else if (name === 'hip_sway') {
      this._add('hips', 0, Math.sin(t * 2.2) * 0.16 * k, Math.sin(t * 2.2) * 0.10 * k);
      this._add('chest', 0, -Math.sin(t * 2.2) * 0.08 * k, 0);
      this._add('head', 0, Math.sin(t * 1.1) * 0.05 * k, 0);

    } else if (name === 'fix_hair') {
      this._blend('rightUpperArm', -0.20, 1.00, 0.10, k);
      this._blend('rightLowerArm', 0.80, 1.70, 0.30, k);
      this._blend('rightHand', 0.25, 0, 0, k);
      this._add('rightHand', 0, Math.sin(t * 4) * 0.12 * k, 0);
      this._add('head', 0, 0, -0.05 * k);

    } else if (name === 'talk') {
      this._add('rightUpperArm', 0, 0, 0.18 * k);
      this._add('rightLowerArm', 0.45 * k, 0.30 * k, 0);
      this._add('leftUpperArm', 0, 0, -0.08 * k);
      this._add('head', 0, Math.sin(t * 1.7) * 0.03 * k, 0);
    }
  };

  // ------------------------------------------------------------------ public

  EvoxaAvatar.prototype.setState = function (state) {
    if (!state) return;
    var s = String(state).toLowerCase();
    if ((s === 'listening' || s === 'thinking') && this._sleeping) {
      this._sleeping = false;
      this.doAction('wake', { duration: 2.2 });
    }
    this.state = s;
    if (this.state !== 'speaking') {
      this._speaking = false;
      this._audioDriven = false;
    } else {
      this._nextSpeakGestureAt = performance.now() + 2500 + Math.random() * 2500;
    }
    if (this.state === 'idle') this._nextAutoAt = performance.now() + 8000 + Math.random() * 7000;
    this._syncStateClip(this.state === 'speaking' || this.state === 'thinking' || this.state === 'responding');
  };

  EvoxaAvatar.prototype.setEmotion = function (name) {
    var e = String(name || 'neutral').toLowerCase();
    if (!EMOTIONS[e]) e = 'neutral';
    this.emotion = e;
  };

  EvoxaAvatar.prototype.setAccent = function (name) {
    this.accent = name || 'cyan';
    var c = ACCENTS[this.accent] || ACCENTS.cyan;
    if (this.rimLight) this.rimLight.color.setHex(c);
    if (this.glowLight) this.glowLight.color.setHex(c);
  };

  EvoxaAvatar.prototype.setLevel = function (v) {
    this.level = clamp(Number(v) || 0, 0, 1);
  };

  EvoxaAvatar.prototype.lookAt = function (x, y) {
    this._lookTX = clamp(Number(x) || 0, -1, 1) * 0.58;
    this._lookTY = clamp(Number(y) || 0, -1, 1) * 0.36;
    this._lookUntil = performance.now() + 2600;
  };

  /**
   * Audio frame from the native TTS analyser. rms/low/mid/high are 0..1.
   * The analyser runs on the actual TTS AudioTrack, so the mouth is tied to
   * the speaker output instead of an estimated text timeline.
   */
  EvoxaAvatar.prototype.audioFrame = function (rms, low, mid, high) {
    if (this._disposed) return;
    this._lastAudioAt = performance.now();
    this._audioDriven = true;
    this._speaking = true;
    if (this.state !== 'speaking') {
      this.state = 'speaking';
      this._nextSpeakGestureAt = performance.now() + 2600 + Math.random() * 2600;
      this._syncStateClip(true);
    }
    this._a.rms = clamp(Number(rms) || 0, 0, 1);
    this._a.low = clamp(Number(low) || 0, 0, 1);
    this._a.mid = clamp(Number(mid) || 0, 0, 1);
    this._a.high = clamp(Number(high) || 0, 0, 1);
  };

  EvoxaAvatar.prototype.speak = function (text) {
    this._seq = speechSequence(text);
    this._si = 0;
    this._speechAt = performance.now() + 80;
    this._audioDriven = false;
    this._speaking = true;
    this.state = 'speaking';
    this._nextSpeakGestureAt = performance.now() + 2600 + Math.random() * 2600;
    this._syncStateClip(true);
  };

  EvoxaAvatar.prototype.stopSpeak = function () {
    this._speaking = false;
    this._audioDriven = false;
    this._a.rms = 0;
    // The update loop eases the visemes to zero; force the instant close too
    // so a barge-in or STOP never leaves the mouth open.
    for (var i = 0; i < MOUTH.length; i++) this._mouth[MOUTH[i]] = 0;
    if (this.vrm && this.vrm.expressionManager) {
      for (var j = 0; j < MOUTH.length; j++) {
        this.vrm.expressionManager.setValue(MOUTH[j], 0);
      }
    }
    if (this.state === 'speaking') this.state = 'idle';
    this._syncStateClip(true);
  };

  EvoxaAvatar.prototype.gesture = function (name) {
    if (!name) return;
    var g = String(name).toLowerCase();
    // Wave/think/point/shrug/talk are full performances now (motion clips
    // or the pose library); only the head nod stays a lightweight overlay.
    if (g === 'wave' || g === 'think' || g === 'point' || g === 'shrug' ||
        g === 'talk' || g === 'talking') {
      this.doAction(g === 'talking' ? 'talk' : g);
      return;
    }
    if (g === 'listen') { this.doAction('think'); return; }
    this._gesture = g;
    this._gestureAt = this._t;
    this._gestureDur = g === 'nod' ? 0.8 : 1.4;
  };

  /**
   * Perform a full-body action. Names accept spaces/hyphens and common
   * synonyms ("blow kiss", "go to sleep"). Options: duration seconds,
   * intensity 0..1. The action is procedural, so it can be interrupted by any
   * other action or by a new conversation state.
   */
  EvoxaAvatar.prototype.doAction = function (name, opts) {
    opts = opts || {};
    var n = normalizeAction(name);
    if (!n) return false;
    if (n === 'idle' || n === 'stop' || n === 'reset') {
      this._clipActionUntil = 0;
      this._endAction();
      return true;
    }
    var clipKey = CLIP_ACTIONS[n];
    if (clipKey && this._clips[clipKey] && this.mixer) {
      this._endAction();
      var cdur = Number(opts.duration);
      if (!(cdur > 0)) cdur = CLIP_DUR[clipKey] || ACTION_DUR[n] || 3;
      var rate = (n === 'run' && clipKey === 'walk') ? 1.55 : 1;
      this._playClip(clipKey, 0.35, true, rate);
      this._clipActionUntil = this._t + cdur;
      this._gesture = '';
      this._nextAutoAt = this._t + cdur + 5 + Math.random() * 5;
      return true;
    }
    // Pose-layer actions take over from any running clip action.
    this._clipActionUntil = 0;
    this._syncStateClip(false);
    if (n === 'wake') this._sleeping = false;
    var dur = Number(opts.duration);
    if (!(dur > 0)) dur = ACTION_DUR[n] || 2.4;
    var hold = n === 'sleep' && !(Number(opts.duration) > 0);
    if (hold) dur = 0;
    this._sleeping = hold;
    if (this.vrm) {
      this.vrm.scene.position.y = this._baseSceneY || 0;
      this.vrm.scene.rotation.y = this._baseSceneRotY == null ? Math.PI : this._baseSceneRotY;
    }
    this._action = { name: n, hold: hold };
    this._actionStart = this._t;
    this._actionDur = dur;
    this._actionIntensity = clamp(Number(opts.intensity) || 1, 0.2, 1.5);
    this._gesture = '';
    this._nextAutoAt = this._t + (hold ? 20 : dur + 5 + Math.random() * 5);
    if (this._baseSceneY == null) this._baseSceneY = 0;
    if (this._baseSceneRotY == null) this._baseSceneRotY = Math.PI;
    return true;
  };

  EvoxaAvatar.prototype.setAuto = function (on) {
    this._autoEnabled = on !== false;
    if (this._autoEnabled) this._nextAutoAt = this._t + 8 + Math.random() * 8;
  };

  EvoxaAvatar.prototype._endAction = function () {    this._action = null;
    this._sleeping = false;
    this._actionDur = 0;
    if (this.vrm) {
      this.vrm.scene.position.y = this._baseSceneY || 0;
      this.vrm.scene.rotation.y = this._baseSceneRotY == null ? Math.PI : this._baseSceneRotY;
    }
    this._nextAutoAt = this._t + 7 + Math.random() * 6;
    this._syncStateClip(false);
  };

  EvoxaAvatar.prototype._autoAction = function () {
    if (Math.random() < 0.12) {
      // An occasional short nap. Any conversation state wakes her instantly.
      this.doAction('sleep', { duration: 12 + Math.random() * 10, intensity: 0.9 });
      this._nextAutoAt = this._t + 24 + Math.random() * 12;
      return;
    }
    var a = AUTO_ACTIONS[Math.floor(Math.random() * AUTO_ACTIONS.length)] || 'look_around';
    this.doAction(a, { intensity: 0.65 + Math.random() * 0.3 });
    this._nextAutoAt = this._t + (ACTION_DUR[a] || 2.5) + 7 + Math.random() * 9;
  };


  EvoxaAvatar.prototype.resize = function () {
    if (!this.renderer || !this.camera) return;
    var el = this.canvas;
    var w = el.clientWidth || (el.parentNode && el.parentNode.clientWidth) || 320;
    var h = el.clientHeight || (el.parentNode && el.parentNode.clientHeight) || 300;
    var dpr = Math.min(this.maxDpr || (window.devicePixelRatio || 1), 2.5);
    if (w < 2 || h < 2) return;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this._frameShot();
    this.camera.updateProjectionMatrix();
  };

  EvoxaAvatar.prototype._frameShot = function () {
    var cam = this.camera;
    if (!cam) return;
    var aspect = cam.aspect || 0.8;
    var headY = this._headY || 1.42;
    var chestY = this._chestY || 1.06;
    // Bust framing: hair crown down to the waist. Wide stages open up a
    // little so the uniform and skirt are visible.
    var top = headY + 0.20;
    var bottom = chestY - (aspect > 1.12 ? 0.30 : 0.16);
    var visible = (top - bottom) * (aspect > 1.12 ? 1.12 : 1.04);
    var dist = (visible / 2) / Math.tan(cam.fov * DEG / 2);
    var cy = (top + bottom) / 2 - 0.015;
    cam.position.set(0, cy + 0.01, dist);
    cam.lookAt(0, cy, 0);
    this._gazeBase = new T.Vector3(0, headY, dist);
  };

  EvoxaAvatar.prototype._loop = function () {
    var self = this;
    var raf = function () { self._tick(); };
    this._raf = (window.requestAnimationFrame || function (f) { return setTimeout(f, 16); })(raf);
  };

  EvoxaAvatar.prototype._tick = function () {
    if (this._disposed) return;
    var self = this;
    this._raf = (window.requestAnimationFrame || function (f) { return setTimeout(f, 16); })(function () { self._tick(); });
    if (!this.ready) return;
    var now = performance.now();
    var dt = this._last ? (now - this._last) / 1000 : 0.016;
    this._last = now;
    if (dt > 0.10) dt = 0.10;
    this._t += dt;
    if (document.hidden) return;
    this._update(dt, this._t);
    this.renderer.render(this.scene, this.camera);
  };

  EvoxaAvatar.prototype._update = function (dt, t) {
    var st = this.state;
    var em = this.emotion;
    var mf = this.vrm.expressionManager;
    var now = performance.now();

    // Self-directed behaviour: when nothing else is happening she stretches,
    // looks around, dances, fixes her hair, or takes a short nap. Speaking
    // bodies come from the talking clip, not from procedural gestures.
    if (this.ready && !this._action && !this._clipActionUntil) {
      if (this._autoEnabled && !this._sleeping && (st === 'idle' || st === 'offline') &&
          now > this._nextAutoAt) {
        this._autoAction();
      }
    }
    if (this._clipActionUntil && t > this._clipActionUntil) {
      this._clipActionUntil = 0;
      this._syncStateClip(false);
    }

    var useClips = !!(this.mixer && this._activeClipAction);
    var clipSnap = null;
    if (useClips) {
      this.mixer.update(dt);
      if (this._action) clipSnap = this._snapPose();
      // A freshly baked state clip takes over as soon as it is ready.
      if (!this._action && !this._clipActionUntil &&
          this._stateClipKey() !== this._activeClipKey) this._syncStateClip(false);
    }
    if (this._action) {
      // Calibrated pose layer, blended over the clip pose by its envelope.
      this._rest();
      this._hipsReset();
      this._baseStance();
      this._poseState(st, t);
      this._poseEmotion(em, t);
      this._poseIdle(st, t);
      this._poseAction(t);
      if (clipSnap) this._blendPoseLayer(clipSnap);
    } else if (useClips) {
      this._poseStateLite(st, t);
    } else {
      this._rest();
      this._hipsReset();
      this._baseStance();
      this._poseState(st, t);
      this._poseEmotion(em, t);
      this._poseIdle(st, t);
      this._poseAction(t);
    }

    if (this._gesture) {
      var gp = (t - this._gestureAt) / (this._gestureDur || 1.2);
      if (gp >= 1) this._gesture = '';
      else this._poseGesture(this._gesture, t, gp);
    }

    // ------------------------------------------------------------- mouth
    var target = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    var open = 0;
    var audioFresh = this._audioDriven && (now - this._lastAudioAt) < 420;
    if (audioFresh) {
      var a = this._a;
      var sum = a.low + a.mid + a.high + 0.0001;
      var l = a.low / sum, m = a.mid / sum, h = a.high / sum;
      open = Math.pow(a.rms, 0.62);
      target.aa = open * (0.22 + 0.78 * l);
      target.oh = open * (0.15 + 0.85 * m);
      target.ee = open * (0.10 + 0.90 * h);
      target.ih = open * 0.58 * h;
      target.ou = open * 0.38 * m;
    } else if (this._speaking) {
      var elapsed = now - this._speechAt;
      while (this._si < this._seq.length && elapsed > this._seq[this._si].at + this._seq[this._si].dur) this._si++;
      var s = this._seq[this._si];
      if (s && elapsed >= s.at) {
        var ka = (elapsed - s.at) / 55;
        var kb = (s.at + s.dur - elapsed) / 65;
        var k = clamp(Math.min(ka, kb), 0, 1);
        if (s.v) {
          for (var vi in s.v) target[vi] = (target[vi] || 0) + s.v[vi] * k;
        }
        open = clamp(k * 0.92, 0, 1);
      } else if (this._si >= this._seq.length) {
        this._speaking = false;
      }
    }
    // Plosive closure is part of the sequence; audio RMS also drops naturally.

    var attack = 0.35, release = 0.20;
    for (var i = 0; i < MOUTH.length; i++) {
      var name = MOUTH[i];
      var tv = clamp(target[name], 0, 1);
      var cur = this._mouth[name] || 0;
      var step = tv > cur ? attack : release;
      // ~60 fps frame-rate-independent damping.
      this._mouth[name] = damp(cur, tv, step * 32, dt);
      mf.setValue(name, this._mouth[name]);
    }

    // --------------------------------------------------------- expression
    var weights = {};
    var preset = EMOTIONS[em] || EMOTIONS.neutral;
    for (var f in preset) weights[f] = preset[f];
    if (em === 'neutral') {
      if (st === 'listening' || st === 'wake') weights.happy = Math.max(weights.happy || 0, 0.16);
      if (st === 'speaking') weights.happy = Math.max(weights.happy || 0, 0.18);
      if (st === 'thinking' || st === 'responding') weights.angry = Math.max(weights.angry || 0, 0.07);
    }
    // Performance expressions (sleepy, gushing, crying, angry, shy…) blend on
    // top of the conversational emotion while an action is playing.
    if (this._action && this._actionEnv > 0) {
      var ap = ACTION_EXPR[this._action.name];
      if (ap) {
        for (var ak in ap) weights[ak] = Math.max(weights[ak] || 0, ap[ak] * this._actionEnv);
      }
    }
    // Amplitude-coupled micro-expression: cheeks lift slightly on stressed
    // syllables, and the whole face reacts to a loud/emphatic phrase.
    if (open > 0.2) {
      weights.happy = (weights.happy || 0) + open * 0.10;
      weights.relaxed = (weights.relaxed || 0) + open * 0.05;
    }
    for (var fi = 0; fi < FACE.length; fi++) {
      var fn = FACE[fi];
      var fv = weights[fn] || 0;
      this._expr[fn] = damp(this._expr[fn] || 0, fv, 6, dt);
      mf.setValue(fn, this._expr[fn]);
    }

    // ------------------------------------------------------------- blink
    if (now > this._nextBlink) {
      this._blinkStart = now;
      this._nextBlink = now + 2500 + Math.random() * 3000;
      this._secondBlink = Math.random() < 0.24 ? now + 120 + Math.random() * 90 : 0;
    }
    if (this._blinkStart >= 0 && now > this._blinkStart + 130 && this._secondBlink && now >= this._secondBlink) {
      this._blinkStart = now;
      this._secondBlink = 0;
    }
    var bt = this._blinkStart >= 0 ? (now - this._blinkStart) / 130 : 2;
    var blink = bt < 1 ? (bt < 0.45 ? bt / 0.45 : (1 - bt) / 0.55) : 0;
    if (this._action && this._actionEnv > 0) {
      var holdBlink = (ACTION_BLINK[this._action.name] || 0) * this._actionEnv;
      if (holdBlink > blink) blink = holdBlink;
    }
    mf.setValue('blink', clamp(blink, 0, 1));

    // -------------------------------------------------------------- gaze
    var tx = 0, ty = 0;
    var lookActive = now < this._lookUntil;
    if (lookActive) {
      tx = this._lookTX;
      ty = this._lookTY;
    } else if (st === 'thinking' || st === 'responding') { tx = -0.18; ty = 0.12; }
    else if (st === 'listening' || st === 'wake' || st === 'speaking') { tx = 0.02 * Math.sin(t * 0.7); ty = 0.01; }
    else { tx = 0.20 * Math.sin(t * 0.37); ty = 0.06 * Math.sin(t * 0.61 + 1); }
    this._gazeX = damp(this._gazeX, tx, 6, dt);
    this._gazeY = damp(this._gazeY, ty, 6, dt);
    if (this._look) {
      var d = this._gazeBase ? this._gazeBase.z : 2.2;
      this._look.position.set(this._gazeX * 0.55, this._headY - 0.01 + this._gazeY * 0.42, d);
    }
    // Subtle head/neck tracking so the gaze is not only eyeballs.
    this._add('head', -this._gazeY * 0.06, this._gazeX * 0.16, 0);
    this._add('neck', -this._gazeY * 0.02, this._gazeX * 0.05, 0);

    // Speaking micro-nods on stressed syllables / loud frames.
    if (open > 0.18 && (st === 'speaking' || audioFresh)) {
      this._add('head', Math.sin(t * 11) * 0.018 * open, 0, 0);
      this._add('chest', Math.sin(t * 9) * 0.006 * open, 0, 0);
    }

    if (this.vrm) this.vrm.update(dt);
  };

  EvoxaAvatar.prototype._poseIdle = function (st, t) {
    // Gentle chest breathing is always on.
    this._add('spine', Math.sin(t * 1.05) * 0.006, Math.sin(t * 0.47) * 0.008, 0);
    this._add('chest', Math.sin(t * 1.05 + 0.4) * 0.008, 0, 0);
    if (st === 'idle' || st === 'offline') {
      this._add('head', Math.sin(t * 0.63) * 0.014, Math.sin(t * 0.31) * 0.055, Math.sin(t * 0.47) * 0.014);
      this._add('hips', 0, Math.sin(t * 0.43) * 0.012, Math.sin(t * 0.86) * 0.005);
    } else if (st === 'listening' || st === 'wake') {
      this._add('head', Math.sin(t * 1.5) * 0.018 + this.level * 0.03,
        Math.sin(t * 0.75) * 0.035, 0.035 + Math.sin(t) * 0.018);
      this._add('chest', Math.sin(t * 1.2) * 0.006 + this.level * 0.01, 0, 0);
    } else if (st === 'thinking' || st === 'responding') {
      this._add('head', Math.sin(t * 1.25) * 0.025, 0.05 + Math.sin(t * 0.65) * 0.03, -0.04);
    } else if (st === 'speaking') {
      this._add('head', Math.sin(t * 2.3) * 0.022, Math.sin(t * 1.05) * 0.05, Math.sin(t * 1.6) * 0.02);
      this._add('chest', 0, Math.sin(t * 1.3) * 0.018, 0);
    }
    // Weight shift.
    var ws = Math.sin(t * 0.4) * 0.01;
    this._add('hips', 0, ws, ws * 0.5);
  };

  EvoxaAvatar.prototype.dispose = function () {
    if (this._disposed) return;
    this._disposed = true;
    if (this._raf) cancelAnimationFrame(this._raf);
    if (this._timer) clearTimeout(this._timer);
    if (this._ro) { try { this._ro.disconnect(); } catch (e) { } }
    window.removeEventListener('resize', this._onResize);
    if (this.canvas && this._onContextLost) this.canvas.removeEventListener('webglcontextlost', this._onContextLost);
    if (this.canvas && this._onPointer) {
      this.canvas.removeEventListener('pointerdown', this._onPointer);
      this.canvas.removeEventListener('pointermove', this._onPointer);
      this.canvas.removeEventListener('pointerup', this._onPointer);
      this.canvas.removeEventListener('pointercancel', this._onPointer);
    }
    if (this.mixer) {
      try { this.mixer.stopAllAction(); } catch (e) { }
      this.mixer = null;
    }
    if (this.vrm) {
      this.scene.remove(this.vrm.scene);
      this.vrm.scene.traverse(function (o) {
        if (o.isMesh) {
          if (o.geometry) o.geometry.dispose();
          var mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach(function (m) {
            if (!m) return;
            if (m.map) m.map.dispose();
            if (m.normalMap) m.normalMap.dispose();
            m.dispose && m.dispose();
          });
        }
      });
      this.vrm = null;
    }
    if (this.renderer) {
      try { this.renderer.dispose(); } catch (e) { }
      this.renderer = null;
    }
  };

  window.EvoxaAvatar = EvoxaAvatar;
})();
