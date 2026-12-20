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
  var MODEL = window.EVOXA_AVATAR_MODEL || 'avatar.vrm';
  var DEG = Math.PI / 180;

  var ACCENTS = {
    cyan: 0x6a8dff,
    violet: 0x8b5cf6,
    emerald: 0x34d399,
    amber: 0xf0b34a,
    rose: 0xf472b6
  };

  // Emotion presets. The uploaded VRM is VRM 0.x, whose groups three-vrm
  // exposes as happy / relaxed / angry / sad / Surprised / aa / ih / ou / ee /
  // oh / blink. Unknown groups are simply ignored.
  var EMOTIONS = {
    happy:    { happy: 0.55 },
    thinking: { angry: 0.10 },
    surprised:{ Surprised: 0.82, happy: 0.06 },
    playful:  { happy: 0.38 },
    serious:  { angry: 0.24 },
    neutral:  {}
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
  // Which viseme owns each phoneme's closure (bilabials shut both lips).
  var CLOSER = { a: 'aa', e: 'ee', i: 'ih', o: 'oh', u: 'ou', y: 'ih' };
  var FACE = ['happy', 'relaxed', 'angry', 'sad', 'Surprised'];

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function damp(a, b, k, dt) { return lerp(a, b, 1 - Math.exp(-k * dt)); }
  function smooth(v) { v = clamp(v, 0, 1); return v * v * (3 - 2 * v); }

  // ------------------------------------------------------- speech (4.6.2)
  // Written from scratch for this build: a syllable sequencer with real
  // mouth closure between syllables, and phrase/stress envelopes that drive
  // the speaking motion. No clips, no old pose code.
  var VOWEL_CLASS = { a: 'a', e: 'e', i: 'i', o: 'o', u: 'u', y: 'i' };
  var PAUSE_MS = { '.': 300, '!': 300, '?': 320, ',': 180, ';': 180, ':': 180, '-': 90 };

  function speechTimeline(text) {
    var clean = String(text || '')
      .replace(/https?:\/\/\S+/g, ' link ')
      .replace(/[^\w\s.,!?;:'-]/g, ' ');
    var tokens = [];
    var at = 0;
    var words = clean.split(/\s+/);
    for (var w = 0; w < words.length && tokens.length < 1200; w++) {
      var word = words[w];
      var bare = word.replace(/[.,!?;:]+$/, '').toLowerCase();
      if (bare) {
        var groups = bare.match(/[^aeiouy]*[aeiouy]+(?:[^aeiouy]*$)?/g) || [bare];
        for (var g = 0; g < groups.length; g++) {
          var chunk = groups[g];
          var vowel = (chunk.match(/[aeiouy]/) || ['a'])[0];
          var vis = VOWEL_CLASS[vowel] || 'a';
          var stress = g === 0 ? 1 : 0.6;
          if (/^[mbp]/.test(chunk)) {
            tokens.push({ t: 'close', at: at, dur: 60, stress: stress });
            at += 60;
          }
          var dur = clamp(110 + chunk.length * 14, 120, 210) / stress;
          tokens.push({ t: 'v', at: at, dur: dur, v: vis, stress: stress });
          at += dur;
        }
      }
      var punct = (word.match(/[.,!?;:-]+$/) || [''])[0];
      if (punct) at += PAUSE_MS[punct.charAt(0)] || 120;
      else at += 70;
    }
    if (!tokens.length) tokens.push({ t: 'v', at: 0, dur: 180, v: 'a', stress: 1 });
    return { tokens: tokens, duration: at + 150 };
  }

  function EvoxaAvatar(canvas) {
    this.canvas = canvas;
    this.ok = false;
    this.ready = false;
    this.state = 'idle';
    this.emotion = 'neutral';
    this.accent = 'violet';
    this.level = 0;
    this.onReady = null;
    this.onFallback = null;
    this._failed = false;
    this._speaking = false;
    this._seq = [];
    this._si = 0;
    this._speechAt = 0;
    this._timeline = null;
    this._sayStart = 0;
    this._sayDur = 0;
    this._breathClock = 0;
    this._nodOffset = 0;
    this._nodVel = 0;
    this._audioDriven = false;
    this._lastAudioAt = 0;
    this._a = { rms: 0, low: 0, mid: 0, high: 0 };
    this._mouth = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    this._expr = {};
    this._blinkAt = 0;
    this._blinkStart = -1;
    this._secondBlink = 0;
    this._hipsRestPos = null;
    this._hipsRestWorldY = 0.78;
    this._stage = { x: 0, y: 0, z: 0, yaw: 0 };
    this._stageT = { x: 0, y: 0, z: 0, yaw: 0 };
    this._shotScale = 1;
    this._shotTarget = 1;
    this._shotDist = 0;
    this._shotCY = 0;
    // Free camera: yaw/pitch (radians) + distance scale around her, damped
    // toward the targets. All zero/1.0 is the original fixed framing.
    this._camYaw = 0;
    this._camPitch = 0;
    this._camScale = 1;
    this._camYawT = 0;
    this._camPitchT = 0;
    this._camScaleT = 1;
    this._fullBody = false;
    this._renderZoom = 1;
    this._dprCur = 0;
    this._frameEma = 16;
    this._dprFrames = 0;
    this._dprGood = 0;
    this._poseScene = { dx: 0, dy: 0, spin: 0, roll: 0 };
    this._reactAt = -9;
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
    this.maxDpr = Math.min(window.devicePixelRatio || 1, 3);
    this._dprCur = this.maxDpr;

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
    var hipsB = this._bone('hips');
    if (hipsB) {
      hipsB.updateWorldMatrix(true, false);
      this._hipsRestWorldY = hipsB.getWorldPosition(new T.Vector3()).y;
    }
    this._buildMorphDriver();
    if (vrm.lookAt) {
      this._look = new T.Object3D();
      this._look.position.set(0, this._headY, 2.2);
      this.scene.add(this._look);
      try { vrm.lookAt.target = this._look; } catch (e) { }
    }
    this._baseSceneY = vrm.scene.position.y;
    this._baseSceneX = vrm.scene.position.x;
    this._baseSceneZ = vrm.scene.position.z;
    this._baseSceneRotY = vrm.scene.rotation.y;
    this.resize();
    this.ready = true;
    this.ok = true;
    if (this._timer) clearTimeout(this._timer);
    if (typeof this.onReady === 'function') this.onReady();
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
    if (hips) {
      try {
        var hp = new T.Vector3();
        hips.getWorldPosition(hp);
        this._hipsRestWorldY = hp.y;
      } catch (e) { }
    }
  };

  EvoxaAvatar.prototype._rest = function () {
    for (var n in this._base) {
      var b = this._bone(n);
      if (b) b.rotation.copy(this._base[n]);
    }
  };

  // ------------------------------------------------------------ skeleton
  // No motion clips remain (4.5): bones rest at bind pose every frame via
  // _rest()/_hipsReset() in _update; only face/gaze motion is driven.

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

  // ------------------------------------------------------- stage & touch
  // She is not pinned to a stage box: the rig can travel across the screen
  // (walk/run locomotion), turn, sit on a chat bubble, and react to being
  // touched or dragged. _stage is the damped current offset, _stageT the
  // target; the scene transform is composed once per frame in _update.

  EvoxaAvatar.prototype.avatarBox = function () {
    var self = this;
    try {
      var head = this._bone('head'), hips = this._bone('hips');
      if (!head || !hips || !this.camera) return null;
      var proj = function (node, dy) {
        var v = new T.Vector3();
        node.getWorldPosition(v);
        v.y += dy || 0;
        v.project(self.camera);
        return { x: v.x * 0.5 + 0.5, y: 0.5 - v.y * 0.5 };
      };
      var hp = proj(head, 0.24), bp = proj(hips, -0.08);
      var hw = 0.3;
      var sl = this._bone('leftShoulder'), sr = this._bone('rightShoulder');
      if (sl && sr) {
        var a1 = proj(sl, 0), a2 = proj(sr, 0);
        hw = Math.max(0.1, Math.abs(a2.x - a1.x) * 0.8);
      }
      var cx = (hp.x + bp.x) / 2;
      return {
        cx: cx,
        top: Math.min(hp.y, bp.y),
        bottom: Math.max(hp.y, bp.y),
        halfW: hw
      };
    } catch (e) { return null; }
  };

  // ---------------------------------------------------------- free camera
  // Manual viewer control only (drag/pinch/wheel from the touch layer):
  // orbit/zoom/reset around her. Not an action — she does not move.
  EvoxaAvatar.prototype.orbitBy = function (dx, dy, w, h) {
    var width = Math.max(1, Number(w) || 320);
    var height = Math.max(1, Number(h) || 300);
    this._camYawT = clamp((this._camYawT || 0) - (Number(dx) || 0) / width * Math.PI * 1.15, -Math.PI, Math.PI);
    this._camPitchT = clamp((this._camPitchT || 0) + (Number(dy) || 0) / height * 0.9, -0.22, 0.72);
  };

  EvoxaAvatar.prototype.zoomBy = function (factor) {
    var f = Number(factor);
    if (!(f > 0)) return;
    this._camScaleT = clamp((this._camScaleT || 1) * f, 0.45, 2.4);
  };

  EvoxaAvatar.prototype.resetCamera = function () {
    this._camYawT = 0;
    this._camPitchT = 0;
    this._camScaleT = 1;
  };

  EvoxaAvatar.prototype._camIsFree = function () {
    return Math.abs(this._camYawT || 0) > 0.015 ||
      Math.abs(this._camPitchT || 0) > 0.015 ||
      Math.abs((this._camScaleT || 1) - 1) > 0.015;
  };

  EvoxaAvatar.prototype._applyCamera = function () {
    if (!this.camera || !this._shotDist) return;
    var cy = this._shotCY || 0;
    var sg = this._stage || { x: 0, y: 0, z: 0 };
    var free = this._camIsFree();
    var tx = free ? (sg.x || 0) : 0;
    var ty = cy + (free ? (sg.y || 0) : 0);
    var tz = free ? (sg.z || 0) : 0;
    var dist = this._shotDist * (this._shotScale || 1) * (this._camScale || 1);
    var yaw = this._camYaw || 0;
    var pitch = this._camPitch || 0;
    var cp = Math.cos(pitch);
    this.camera.position.set(
      tx + Math.sin(yaw) * cp * dist,
      ty + Math.sin(pitch) * dist,
      tz + Math.cos(yaw) * cp * dist);
    this.camera.lookAt(tx, ty, tz);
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

  // -------------------------------------------------------------------- pose

  EvoxaAvatar.prototype._baseStance = function () {
    this._set('leftUpperArm', 0.12, null, 1.18);
    this._set('rightUpperArm', 0.12, null, -1.18);
    this._set('leftLowerArm', -0.14, null, 0.10);
    this._set('rightLowerArm', -0.14, null, -0.10);
    this._set('leftShoulder', 0, null, 0.03);
    this._set('rightShoulder', 0, null, -0.03);
  };

  EvoxaAvatar.prototype.setState = function (state) {
    if (!state) return;
    var s = String(state).toLowerCase();
    this.state = s;
    if (this.state !== 'speaking') {
      this._speaking = false;
      this._audioDriven = false;
    }
  };

  EvoxaAvatar.prototype.setEmotion = function (name) {
    var e = String(name || 'neutral').toLowerCase();
    if (!EMOTIONS[e]) e = 'neutral';
    this.emotion = e;
  };

  EvoxaAvatar.prototype.setAccent = function (name) {
    this.accent = name || 'violet';
    var c = ACCENTS[this.accent] || ACCENTS.violet;
    if (this.rimLight) this.rimLight.color.setHex(c);
    if (this.glowLight) this.glowLight.color.setHex(c);
  };

  EvoxaAvatar.prototype.setLevel = function (v) {
    this.level = clamp(Number(v) || 0, 0, 1);
  };

  // Floating mode shows her whole body (head to feet) instead of the bust
  // framing used by the split/fullscreen layouts.
  EvoxaAvatar.prototype.setFullBody = function (on) {
    this._fullBody = !!on;
    if (this.renderer && this.camera) this.resize();
  };

  // Floating resize: dolly the full-body camera in/out. Independent of the
  // canvas rect size, so pinch-to-bigger never fights a screen-edge clamp.
  EvoxaAvatar.prototype.setRenderZoom = function (z) {
    // No upper limit: the user can grow her as large as they want.
    var nz = Number(z);
    if (!isFinite(nz) || nz <= 0) return;
    nz = Math.max(0.2, nz);
    if (Math.abs(nz - (this._renderZoom || 1)) < 0.001) return;
    this._renderZoom = nz;
    if (this.renderer && this.camera) this.resize();
  };

  // Expression fallback: if this model's presets don't resolve through the
  // expression manager (e.g. prefixed morph names from some exporters),
  // drive the morph targets directly by suffix name. Native path is used
  // whenever the manager has a blink expression.
  EvoxaAvatar.prototype._buildMorphDriver = function () {
    this._morphMap = null;
    this._exprOk = false;
    if (!this.vrm) return;
    try {
      var mf = this.vrm.expressionManager;
      if (mf && typeof mf.getExpression === 'function') this._exprOk = !!mf.getExpression('blink');
      else if (mf && mf.expressionMap) this._exprOk = !!mf.expressionMap.blink;
      else if (mf && mf._expressionMap) {
        this._exprOk = !!(mf._expressionMap.blink
          || (mf._expressionMap.get && mf._expressionMap.get('blink')));
      }
    } catch (e) { }
    if (this._exprOk) return;
    var map = {};
    try {
      this.vrm.scene.traverse(function (o) {
        if (!o.isMesh || !o.morphTargetDictionary) return;
        for (var key in o.morphTargetDictionary) {
          var norm = key.replace(/^.*?(Fcl_)/, '$1');
          if (!map[norm]) map[norm] = [];
          map[norm].push({ mesh: o, index: o.morphTargetDictionary[key] });
        }
      });
    } catch (e) { }
    this._morphMap = map;
  };

  // Frozen face (4.6.1): every expression/viseme/blink morph at zero,
  // every frame. Native manager path or fallback morph map, same result:
  // a neutral, completely still face.
  // ------------------------------------------------- speaking face (4.6.2)
  // Timeline-driven lip-sync: per viseme a quick open and a slightly slower
  // close (human mouth), an explicit closure morph whenever the current
  // syllable ends or a bilabial starts, and silence between words. In the
  // native-preset path the mouth morphs are driven by name; in the fallback
  // path every MTH_* morph is zeroed first so nothing can stick open.
  EvoxaAvatar.prototype._speakFace = function (dt, t) {
    var now = performance.now();
    // Two sources, best first:
    //  - audio-driven: real TTS waveform frames from the native analyser
    //    (TtsLipSync) follow the actual sound, so words and lips match;
    //  - timeline: text syllables, used until/unless audio frames arrive.
    var audioFresh = this._audioDriven && (now - (this._lastAudioAt || 0)) < 350;
    var timelineActive = !this._audioDriven && this._speaking && this._timeline
      && now < this._sayStart + this._sayDur + 400;

    if (!audioFresh && !timelineActive) {
      if (this._speaking && !this._audioDriven) this._speaking = false;
      this._mouthDrive(dt, { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }, 0);
      return;
    }

    var target = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    if (audioFresh) {
      var a = this._a;
      var sum = a.low + a.mid + a.high + 0.0001;
      var l = a.low / sum, m = a.mid / sum, h = a.high / sum;
      // Strong, visible opening: RMS^0.55 with a little gain, silent below
      // the noise floor so the mouth really closes in pauses.
      var open = a.rms < 0.035 ? 0 : clamp(Math.pow(a.rms, 0.55) * 1.55, 0, 1);
      target.aa = open * (0.30 + 0.70 * l);
      target.oh = open * (0.20 + 0.80 * m);
      target.ee = open * (0.12 + 0.88 * h);
      target.ih = open * 0.55 * h;
      target.ou = open * 0.40 * m;
    } else {
      var elapsed = Math.max(0, now - this._sayStart);
      var tokens = this._timeline.tokens;
      for (var i = 0; i < tokens.length; i++) {
        var tk = tokens[i];
        if (elapsed < tk.at || elapsed > tk.at + tk.dur) continue;
        var ph = (elapsed - tk.at) / tk.dur;
        var env = ph < 0.30 ? ph / 0.30 : 1 - (ph - 0.30) / 0.70;
        env = clamp(env, 0, 1);
        if (tk.t === 'v') {
          // tk.v is a vowel class (a/e/i/o/u); target is keyed by viseme
          // name (aa/ee/ih/oh/ou). Boosted so the movement is clearly seen.
          var visName = CLOSER[tk.v] || 'aa';
          var amp = env * (0.92 + 0.08 * tk.stress) * 1.15;
          target[visName] = Math.max(target[visName], clamp(amp, 0, 1));
        }
        break;
      }
    }
    var maxV = Math.max(target.aa, target.ih, target.ou, target.ee, target.oh);
    this._mouthDrive(dt, target, maxV);
  };

  // Shared mouth writer: fast attack, quicker release, explicit closure
  // (close morph = 1 - openness) so lips shut between syllables and in
  // pauses. Drives native expression presets, or the fallback morph map.
  EvoxaAvatar.prototype._mouthDrive = function (dt, target, maxV) {
    var mf = this.vrm && this.vrm.expressionManager;
    if (!this._exprOk && this._morphMap) {
      for (var mk in this._morphMap) {
        if (mk.indexOf('Fcl_MTH_') !== 0) continue;
        var ml = this._morphMap[mk];
        for (var mj = 0; mj < ml.length; mj++) {
          var mi = ml[mj].mesh.morphTargetInfluences;
          if (mi && mi[ml[mj].index] != null) mi[ml[mj].index] = 0;
        }
      }
    }
    for (var m = 0; m < MOUTH.length; m++) {
      var name = MOUTH[m];
      var tv = clamp(target[name], 0, 1);
      var cur = this._mouth[name] || 0;
      var rate = tv > cur ? 46 : 30;
      this._mouth[name] = damp(cur, tv, rate, dt);
      if (this._exprOk) { if (mf) mf.setValue(name, this._mouth[name]); }
      else this._setExpr(name, this._mouth[name]);
    }
    this._setExpr('close', clamp(1 - maxV, 0, 1));
  };

  // ------------------------------------------------- speaking motion (4.6.2)
  // Body language while talking, all generated fresh:
  //  - breath: a multi-octave value-noise wander on chest/upperChest whose
  //    pace speeds up between phrases,
  //  - stress nods: a small head pitch impulse at each stressed syllable,
  //    driven through a damped spring (natural overshoot and follow-through,
  //    never a sine wave), with the neck carrying a fraction of it,
  //  - sway: slow low-frequency weight shift from noise on the spine/hips.
  // Self-contained value noise (own hash/lerp): multi-octave, smooth,
  // deterministic, and independent of any earlier helper in this file.
  EvoxaAvatar.prototype._vnoiseSeed = function (seed, x) {
    var xi = Math.floor(x);
    var xf = x - xi;
    var u = xf * xf * (3 - 2 * xf);
    var h = function (n) {
      var v = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453;
      return (v - Math.floor(v)) * 2 - 1;
    };
    var a = h(xi), b = h(xi + 1);
    return a + (b - a) * u;
  };
  EvoxaAvatar.prototype._noise2 = function (seed, x) {
    return this._vnoiseSeed(seed, x) * 0.65 + this._vnoiseSeed(seed + 11.7, x * 2.3) * 0.35;
  };
  EvoxaAvatar.prototype._speakMotion = function (dt, t) {
    var now = performance.now();
    var speaking = this._speaking && now < this._sayStart + this._sayDur + 400;
    if (!speaking) {
      this._nodOffset = damp(this._nodOffset || 0, 0, 10, dt);
      this._nodVel = damp(this._nodVel || 0, 0, 10, dt);
      return;
    }
    this._breathClock = (this._breathClock || 0) + dt;
    var elapsed = Math.max(0, now - this._sayStart);
    // stress impulse: newest stressed syllable onset drives the spring
    var impulse = 0;
    var tokens = this._timeline.tokens;
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      if (tk.t !== 'v' || tk.stress < 0.9) continue;
      var age = elapsed - tk.at;
      if (age >= 0 && age < 90) { impulse = Math.max(impulse, 1 - age / 90); }
    }
    // spring: stiffness 55, damping 12 -> quick nod, soft settle
    this._nodVel = (this._nodVel || 0) + ((0 - (this._nodOffset || 0)) * 55 - this._nodVel * 12) * dt + impulse * 2.4;
    this._nodOffset = (this._nodOffset || 0) + this._nodVel * dt;
    this._nodOffset = clamp(this._nodOffset, -0.09, 0.09);

    var breath = this._noise2(5.2, this._breathClock * 0.55);
    this._add('chest', breath * 0.012 - this._nodOffset * 0.10, 0, 0);
    this._add('upperChest', breath * 0.008, 0, 0);
    this._add('head', this._nodOffset * 0.55, 0, 0);
    this._add('neck', this._nodOffset * 0.22, 0, 0);
    var sway = this._noise2(9.1, this._breathClock * 0.18);
    this._add('spine', 0, sway * 0.012, sway * 0.006);
    this._add('hips', 0, sway * 0.008, 0);
  };

  EvoxaAvatar.prototype._freezeFace = function () {
    if (this._exprOk) {
      var mf = this.vrm && this.vrm.expressionManager;
      if (!mf) return;
      var names = ['aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'happy', 'relaxed', 'angry', 'sad', 'Surprised', 'neutral'];
      for (var i = 0; i < names.length; i++) {
        try { mf.setValue(names[i], 0); } catch (e) { }
      }
      return;
    }
    if (!this._morphMap) return;
    for (var key in this._morphMap) {
      var list = this._morphMap[key];
      for (var j = 0; j < list.length; j++) {
        var inf = list[j].mesh.morphTargetInfluences;
        if (inf && inf[list[j].index] != null) inf[list[j].index] = 0;
      }
    }
  };

  EvoxaAvatar.prototype._setExpr = function (name, value) {
    if (this._exprOk) {
      var mf = this.vrm && this.vrm.expressionManager;
      if (mf) mf.setValue(name, value);
      return;
    }
    var targets = {
      blink: ['Fcl_EYE_Close', 'Fcl_EYE_Close_L', 'Fcl_EYE_Close_R'],
      aa: ['Fcl_MTH_A'], ih: ['Fcl_MTH_I'], ou: ['Fcl_MTH_U'], ee: ['Fcl_MTH_E'], oh: ['Fcl_MTH_O'],
      happy: ['Fcl_ALL_Joy'], relaxed: ['Fcl_ALL_Neutral'], angry: ['Fcl_ALL_Angry'],
      sad: ['Fcl_ALL_Sorrow'], Surprised: ['Fcl_ALL_Surprised'],
      close: ['Fcl_MTH_Close']
    }[name];
    if (!targets || !this._morphMap) return;
    for (var i = 0; i < targets.length; i++) {
      var list = this._morphMap[targets[i]];
      if (!list) continue;
      for (var j = 0; j < list.length; j++) {
        var inf = list[j].mesh.morphTargetInfluences;
        if (inf && inf[list[j].index] != null) inf[list[j].index] = clamp(value, 0, 1);
      }
    }
  };

  EvoxaAvatar.prototype.frameFractions = function () {
    return {
      feet: this._feetFrac != null ? this._feetFrac : 0.95,
      hips: this._hipsFrac != null ? this._hipsFrac : 0.51
    };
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
    }
    this._a.rms = clamp(Number(rms) || 0, 0, 1);
    this._a.low = clamp(Number(low) || 0, 0, 1);
    this._a.mid = clamp(Number(mid) || 0, 0, 1);
    this._a.high = clamp(Number(high) || 0, 0, 1);
  };

  EvoxaAvatar.prototype.speak = function (text) {
    // Fresh speaking motion: timeline of syllables, phrase breath and
    // stress; a bounded utterance window so motion never runs forever.
    this._timeline = speechTimeline(text);
    this._sayStart = performance.now() + 60;
    this._sayDur = this._timeline.duration;
    this._speechAt = this._sayStart;
    this._audioDriven = false;
    this._speaking = true;
    this.state = 'speaking';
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
        this._setExpr(MOUTH[j], 0);
      }
    }
    this._timeline = null;
    this._nodOffset = 0;
    this._nodVel = 0;
    this._setExpr('close', 1);
    if (this.state === 'speaking') this.state = 'idle';
  };

  EvoxaAvatar.prototype.resize = function () {
    if (!this.renderer || !this.camera) return;
    var el = this.canvas;
    var w = el.clientWidth || (el.parentNode && el.parentNode.clientWidth) || 320;
    var h = el.clientHeight || (el.parentNode && el.parentNode.clientHeight) || 300;
    var dpr = this._dprCur || Math.min(this.maxDpr || (window.devicePixelRatio || 1), 3);
    if (w < 2 || h < 2) return;
    // Pixel budget: the surface grows with her (no crop), so cap the
    // backbuffer instead of the size. Small canvases keep full DPR; huge
    // ones render fewer device pixels per CSS pixel instead of lagging.
    var budget = 3.4e6;
    var dprCap = Math.sqrt(budget / Math.max(1, w * h));
    dpr = Math.min(dpr, Math.max(0.6, dprCap));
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
    var top, bottom, visible;
    if (this._fullBody) {
      // Floating-pet framing: crown to soles, whole body free in the scene.
      top = headY + 0.22;
      bottom = -0.03;
      visible = (top - bottom) * 1.05;
    } else {
      // Bust framing: hair crown down to the waist. Wide stages open up a
      // little so the uniform and skirt are visible.
      top = headY + 0.20;
      bottom = chestY - (aspect > 1.12 ? 0.30 : 0.16);
      visible = (top - bottom) * (aspect > 1.12 ? 1.12 : 1.04);
    }
    var dist = (visible / 2) / Math.tan(cam.fov * DEG / 2);
    if (this._fullBody) {
      // Fit her arm span too, not just her height: with arms outstretched
      // (dance, T-pose replies) her hands must never clip the canvas edge.
      // Render zoom (floating resize) then dollies in from that fit, floored
      // at the height-fit distance so her head/feet never crop out.
      var tanV = Math.tan(cam.fov * DEG / 2);
      var distH = 0.95 / (tanV * Math.max(0.3, aspect));
      var fitDist = Math.max(dist, distH);
      // No size floor: past the fit distance she simply fills and overflows
      // the canvas (cropped, still sharp) instead of silently refusing to
      // grow. 0.14 only keeps her outside the camera near plane.
      dist = Math.max(0.14, fitDist / (this._renderZoom || 1));
    }
    var cy = (top + bottom) / 2 - 0.015;
    this._shotDist = dist;
    this._shotCY = cy;
    // World-to-canvas fractions the app uses to stand/sit her on chat
    // bubbles: where her feet and hips land inside this framing.
    var visActual = 2 * dist * Math.tan(cam.fov * DEG / 2);
    var frameTop = cy + visActual / 2;
    this._feetFrac = frameTop / visActual;
    this._hipsFrac = (frameTop - (this._hipsRestWorldY || 0.78)) / visActual;
    this._applyCamera();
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
    // Adaptive resolution: at DPR 2.5 the 26MB model's fill cost can halve
    // the frame rate on mid-range GPUs. Track a frame-time EMA and step the
    // pixel ratio down when frames run long; step back up only after three
    // consecutive fast windows (no oscillation).
    this._frameEma = (this._frameEma || 16) * 0.92 + dt * 1000 * 0.08;
    this._dprFrames = (this._dprFrames || 0) + 1;
    if (this._dprFrames >= 180) {
      this._dprFrames = 0;
      var curDpr = this._dprCur || this.maxDpr || 2.5;
      if (this._frameEma > 27 && curDpr > 1.01) {
        this._dprCur = Math.max(1, Math.round(curDpr * 0.72 * 100) / 100);
        this._dprGood = 0;
        this.resize();
      } else if (this._frameEma < 12.5 && curDpr < (this.maxDpr || 2.5)) {
        this._dprGood = (this._dprGood || 0) + 1;
        if (this._dprGood >= 3) {
          this._dprCur = Math.min(this.maxDpr || 2.5, Math.round(curDpr * 1.3 * 100) / 100);
          this._dprGood = 0;
          this.resize();
        }
      } else {
        this._dprGood = 0;
      }
    }
    this._update(dt, this._t);
    this.renderer.render(this.scene, this.camera);
  };

  EvoxaAvatar.prototype._update = function (dt, t) {
    var st = this.state;
    var em = this.emotion;
    var mf = this.vrm.expressionManager;
    var now = performance.now();

    this._poseScene.dx = 0; this._poseScene.dy = 0;
    this._poseScene.spin = 0; this._poseScene.roll = 0;
    this._rest();
    this._hipsReset();
    this._baseStance();
    this._speakFace(dt, t);
    this._speakMotion(dt, t);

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
    // Eye-head coordination: head/neck follow the damped gaze with a
    // natural lag behind the eyes (no rigid sine tracking).
    if (this._look) {
      var d = this._gazeBase ? this._gazeBase.z : 2.2;
      // The gaze point rides on the camera side, so when the user orbits
      // around her she keeps looking toward them from any angle. At the
      // default front framing this is exactly the original gaze point.
      var cyaw = this._camYaw || 0;
      var cpitch = this._camPitch || 0;
      var fwdX = Math.sin(cyaw) * Math.cos(cpitch);
      var fwdZ = Math.cos(cyaw) * Math.cos(cpitch);
      this._look.position.set(
        fwdX * d + this._gazeX * 0.55 * Math.cos(cyaw),
        this._headY - 0.01 + this._gazeY * 0.42 + Math.sin(cpitch) * d * 0.35,
        fwdZ * d - this._gazeX * 0.55 * Math.sin(cyaw));
    }
    // ------------------------------------------------------- stage & camera
    var sg = this._stage, stg = this._stageT;
    var travel = Math.abs(stg.x - sg.x);
    sg.x = damp(sg.x, stg.x, 3.4, dt);
    sg.y = damp(sg.y, stg.y, 3.0, dt);
    sg.z = damp(sg.z, stg.z, 3.0, dt);
    var dyaw = ((stg.yaw - sg.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    sg.yaw += dyaw * (1 - Math.exp(-3.0 * dt));
    this._shotTarget = travel > 0.04 ? 1.45 : 1;
    this._shotScale = damp(this._shotScale || 1, this._shotTarget, 2.2, dt);
    this._camYaw = damp(this._camYaw || 0, this._camYawT || 0, 7, dt);
    this._camPitch = damp(this._camPitch || 0, this._camPitchT || 0, 7, dt);
    this._camScale = damp(this._camScale || 1, this._camScaleT || 1, 6, dt);
    this._applyCamera();
    var psF = this._poseScene;
    if (this.vrm) {
      var bounce = 0;
      var bt2 = t - this._reactAt;
      if (bt2 >= 0 && bt2 < 0.55) bounce = Math.sin(bt2 / 0.55 * Math.PI) * 0.045;
      this.vrm.scene.position.set(
        (this._baseSceneX || 0) + sg.x + psF.dx,
        (this._baseSceneY || 0) + sg.y + psF.dy + bounce,
        (this._baseSceneZ || 0) + sg.z);
      this.vrm.scene.rotation.set(0,
        (this._baseSceneRotY == null ? Math.PI : this._baseSceneRotY) + sg.yaw + psF.spin,
        psF.roll);
    }

    if (this.vrm) this.vrm.update(dt);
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
