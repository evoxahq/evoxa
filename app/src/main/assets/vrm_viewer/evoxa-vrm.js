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

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function damp(a, b, k, dt) { return lerp(a, b, 1 - Math.exp(-k * dt)); }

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
        antialias: false,
        alpha: true,
        premultipliedAlpha: false,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false
      });
    } catch (e) {
      return false;
    }
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputEncoding = T.sRGBEncoding;
    // MToon already does its own toon ramp; filmic tone mapping washes the
    // cel colours out, so keep the palette linear and bright.
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.maxDpr = Math.min(1.6, window.devicePixelRatio || 1);

    var scene = this.scene = new T.Scene();
    this.camera = new T.PerspectiveCamera(28, 1, 0.05, 20);
    scene.add(new T.AmbientLight(0xfff6ea, 0.40));
    var hemi = this.hemi = new T.HemisphereLight(0xe8f6ff, 0x3a2a24, 0.22);
    scene.add(hemi);
    var key = this.keyLight = new T.DirectionalLight(0xfff2e4, 0.55);
    key.position.set(1.4, 2.4, 2.1);
    scene.add(key);
    var fill = this.fillLight = new T.DirectionalLight(0xb8dcff, 0.20);
    fill.position.set(-2.0, 1.2, 1.6);
    scene.add(fill);
    var rim = this.rimLight = new T.DirectionalLight(ACCENTS.cyan, 0.38);
    rim.position.set(-1.2, 2.0, -2.0);
    scene.add(rim);
    var glow = this.glowLight = new T.PointLight(ACCENTS.cyan, 0.30, 4);
    glow.position.set(0, 1.1, 0.8);
    scene.add(glow);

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

    vrm.scene.traverse(function (o) {
      if (o.isMesh) {
        // Skinned head/hair meshes can be culled incorrectly on Android.
        o.frustumCulled = false;
        o.castShadow = false;
        o.receiveShadow = false;
        if (o.material) {
          var mats = Array.isArray(o.material) ? o.material : [o.material];
          for (var i = 0; i < mats.length; i++) {
            if (mats[i]) mats[i].frustumCulled = false;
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
    this._nextBlink = performance.now() + 2500 + Math.random() * 3000;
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
  };

  EvoxaAvatar.prototype._rest = function () {
    for (var n in this._base) {
      var b = this._bone(n);
      if (b) b.rotation.copy(this._base[n]);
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

  // ------------------------------------------------------------------ public

  EvoxaAvatar.prototype.setState = function (state) {
    if (!state) return;
    this.state = String(state).toLowerCase();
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
    if (this.state !== 'speaking') this.state = 'speaking';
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
  };

  EvoxaAvatar.prototype.gesture = function (name) {
    if (!name) return;
    this._gesture = name;
    this._gestureAt = this._t;
    this._gestureDur = name === 'wave' ? 2.0 : (name === 'nod' ? 0.8 : 1.4);
  };

  EvoxaAvatar.prototype.resize = function () {
    if (!this.renderer || !this.camera) return;
    var el = this.canvas;
    var w = el.clientWidth || (el.parentNode && el.parentNode.clientWidth) || 320;
    var h = el.clientHeight || (el.parentNode && el.parentNode.clientHeight) || 300;
    var dpr = Math.min(this.maxDpr || 1, 1.6);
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

    this._rest();
    this._baseStance();
    this._poseState(st, t);
    this._poseEmotion(em, t);
    this._poseIdle(st, t);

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
      this._add('leftUpperArm', 0, 0, Math.sin(t * 1.5) * 0.02);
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
