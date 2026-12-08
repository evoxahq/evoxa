/* Evoxa 3D companion — a real anime schoolgirl (CC0 VRM) rendered with WebGL.
 *
 * She idles, breathes, blinks, looks around, listens, thinks, talks with
 * viseme lip-sync, waves and nods. Hair and skirt run on VRM spring bones.
 *
 * Public API (mirrors EvoxaOrb so the app can swap the two):
 *   new EvoxaAvatar(canvas) -> init() : boolean
 *   setState(name) | setAccent(name) | setLevel(0..1)
 *   speak(text) | stopSpeak() | gesture(name) | dispose()
 *   onReady / onFallback callbacks (app attaches them before init()).
 */
(function () {
  'use strict';

  var T = window.THREE;
  var V = window.THREE_VRM;
  var MODEL = 'models/evoxa-girl.vrm';
  var DEG = Math.PI / 180;

  var ACCENTS = {
    cyan: 0x22d3ee,
    violet: 0xa78bfa,
    emerald: 0x34d399,
    amber: 0xfbbf24,
    rose: 0xfb7185
  };

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function damp(a, b, k, dt) { return lerp(a, b, 1 - Math.exp(-k * dt)); }

  // Visemes: [jaw open, mouth wide]
  var VISEME = {
    a: [1.0, 0.0], e: [0.68, 0.55], i: [0.42, 0.62], o: [0.92, -0.25],
    u: [0.52, -0.45], y: [0.36, 0.55]
  };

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
        var vm = VISEME[vowel] || [0.5, 0.15];
        var dur = clamp(86 + chunk.length * 19, 92, 205);
        if (/^[mbp]/.test(chunk)) {
          seq.push({ at: at, dur: 46, open: 0.02, wide: 0.1, close: 1 });
          at += 46;
        }
        seq.push({ at: at, dur: dur, open: vm[0], wide: vm[1] });
        at += dur;
      }
      at += /[.!?]$/.test(word) ? 300 : (/[,;:]$/.test(word) ? 195 : 85);
    }
    if (!seq.length) seq.push({ at: 0, dur: 200, open: 0.5, wide: 0 });
    return seq;
  }

  function EvoxaAvatar(canvas) {
    this.canvas = canvas;
    this.ok = false;
    this.ready = false;
    this.state = 'idle';
    this.accent = 'cyan';
    this.level = 0;
    this.onReady = null;
    this.onFallback = null;
    this._failed = false;
    this._speaking = false;
    this._seq = [];
    this._si = 0;
    this._speechAt = 0;
    this._blinkAt = 0;
    this._blinkStart = -1;
    this._gesture = '';
    this._gestureAt = 0;
    this._gazeX = 0;
    this._gazeY = 0;
    this._gazeTX = 0;
    this._gazeTY = 0;
    this._nextFidget = 0;
    this._t = 0;
    this._last = 0;
    this._acc = 0;
    this._frame = 0;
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
        powerPreference: 'low-power'
      });
    } catch (e) {
      return false;
    }
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputEncoding = T.sRGBEncoding;
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.88;
    this.maxDpr = Math.min(1.75, window.devicePixelRatio || 1);

    var scene = this.scene = new T.Scene();
    this.camera = new T.PerspectiveCamera(30, 1, 0.05, 30);
    scene.add(new T.AmbientLight(0xfff6ea, 0.42));
    var key = this.keyLight = new T.DirectionalLight(0xfff2e4, 0.66);
    key.position.set(1.5, 2.6, 2.4);
    scene.add(key);
    var fill = this.fillLight = new T.DirectionalLight(0xa8d8ff, 0.26);
    fill.position.set(-2.2, 1.3, 1.8);
    scene.add(fill);
    var rim = this.rimLight = new T.DirectionalLight(ACCENTS.cyan, 0.6);
    rim.position.set(-1.3, 2.1, -2.2);
    scene.add(rim);
    var glow = this.glowLight = new T.PointLight(ACCENTS.cyan, 0.5, 4);
    glow.position.set(0, 1.1, 0.9);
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

    var loader = new window.GLTFLoader();
    loader.register(function (parser) { return new V.VRMLoaderPlugin(parser); });
    this._timer = setTimeout(function () { if (!self.ready) self._fail(); }, 30000);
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
    try {
      V.VRMUtils.removeUnnecessaryVertices(gltf.scene);
      V.VRMUtils.removeUnnecessaryJoints(gltf.scene);
      V.VRMUtils.combineSkeletons(gltf.scene);
    } catch (e) { }
    // The base model faces -Z; turn her toward the camera.
    vrm.scene.rotation.y = Math.PI;
    vrm.scene.traverse(function (o) {
      if (o.isMesh) {
        o.frustumCulled = false;
        o.castShadow = false;
        o.receiveShadow = false;
      }
    });
    this.scene.add(vrm.scene);

    this._remember();
    this._headY = 1.42;
    var head = this._bone('head');
    if (head) {
      head.updateWorldMatrix(true, false);
      this._headY = head.getWorldPosition(new T.Vector3()).y;
    }
    this._addCollar();
    if (vrm.lookAt) {
      this._look = new T.Object3D();
      this._look.position.set(0, this._headY, 1.4);
      this.scene.add(this._look);
      try { vrm.lookAt.target = this._look; } catch (e) { }
    }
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

  // ------------------------------------------------------------------ collar

  EvoxaAvatar.prototype._addCollar = function () {
    if (!this.vrm) return;
    var segs = 80;
    var pos = [], uvs = [], idx = [];
    for (var i = 0; i <= segs; i++) {
      var a = (i / segs) * Math.PI * 2;
      var sn = Math.sin(a), cs = Math.cos(a);
      var back = (1 - cs) / 2;
      // narrow navy band at the throat, widening into the sailor flap over
      // the shoulders and back.
      var rIn = 0.061;
      var rOut = 0.094 + back * 0.132;
      var yIn = this._headY + 0.055 - 0.115;
      var yOut = 1.318 - back * 0.108;
      var zOut = 0.80 + back * 0.10;
      pos.push(sn * rIn, yIn, cs * rIn * 0.88);
      uvs.push(i / segs, 0);
      pos.push(sn * rOut, yOut, cs * rOut * zOut);
      uvs.push(i / segs, 1);
      if (i < segs) {
        var k = i * 2;
        idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    }
    var geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();

    var c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    var g = c.getContext('2d');
    g.fillStyle = '#1b2b52'; g.fillRect(0, 0, 64, 64);
    g.fillStyle = '#eef2fa';
    g.fillRect(0, 44, 64, 4);
    g.fillRect(0, 52, 64, 4);
    var tex = new T.CanvasTexture(c);
    tex.encoding = T.sRGBEncoding;
    var mat = new T.MeshLambertMaterial({
      map: tex, side: T.DoubleSide, color: 0xffffff,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    });
    var mesh = new T.Mesh(geo, mat);
    mesh.name = 'evoxaSailorCollar';
    mesh.renderOrder = 2;
    mesh.frustumCulled = false;
    this.collar = mesh;

    this.vrm.scene.updateMatrixWorld(true);
    var chest = this.vrm.humanoid.getRawBoneNode('chest');
    if (!chest) return;
    var holder = new T.Group();
    holder.matrixAutoUpdate = false;
    holder.matrix.copy(new T.Matrix4().copy(chest.matrixWorld).invert());
    holder.add(mesh);
    chest.add(holder);
    this._collarHolder = holder;
  };

  // -------------------------------------------------------------------- pose

  EvoxaAvatar.prototype._baseStance = function () {
    this._set('leftUpperArm', 0.10, null, 1.20);
    this._set('rightUpperArm', 0.10, null, -1.20);
    this._set('leftLowerArm', -0.16, null, 0.12);
    this._set('rightLowerArm', -0.16, null, -0.12);
    this._set('leftShoulder', 0, null, 0.03);
    this._set('rightShoulder', 0, null, -0.03);
  };

  EvoxaAvatar.prototype._poseState = function (st, t) {
    if (st === 'listening' || st === 'wake') {
      this._add('head', -0.025, -0.05, 0.06);
      this._add('neck', -0.02, 0, 0);
      this._add('spine', -0.015, 0, 0.01);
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
    this.state = state;
    if (state !== 'speaking') this._speaking = false;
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

  EvoxaAvatar.prototype.speak = function (text) {
    this._seq = speechSequence(text);
    this._si = 0;
    this._speechAt = performance.now() + 140;
    this._speaking = true;
    this.state = 'speaking';
  };

  EvoxaAvatar.prototype.stopSpeak = function () {
    this._speaking = false;
    if (this._mf) {
      this._mf.setValue('aa', 0);
      this._mf.setValue('oh', 0);
      this._mf.setValue('ee', 0);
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
    var dpr = Math.min(this.maxDpr || 1, 2);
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
    // portrait stages get a tighter head-and-torso shot; wide ones show the
    // whole uniform down to the pleated skirt.
    var visible = aspect > 1.12 ? 1.20 : 1.16;
    var dist = (visible / 2) / Math.tan(cam.fov * DEG / 2);
    if (aspect < 0.72) dist *= 0.92;
    var cy = 1.14;
    cam.position.set(0, cy + 0.02, dist);
    cam.lookAt(0, cy + 0.01, 0);
    this._gazeBase = new T.Vector3(0, this._headY, dist);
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
    if (!this.ready) { return; }
    var now = performance.now();
    var dt = this._last ? Math.min(0.06, (now - this._last) / 1000) : 0.016;
    this._last = now;
    // 30 fps is plenty for this scene and halves the battery cost
    this._acc += dt;
    if (this._acc < 0.032) return;
    dt = this._acc; this._acc = 0;
    this._t += dt;
    if (document.hidden) return;
    this._update(dt, this._t);
    this.renderer.render(this.scene, this.camera);
  };

  EvoxaAvatar.prototype._update = function (dt, t) {
    var st = this.state;
    var mf = this.vrm.expressionManager;
    this._mf = mf;

    this._rest();
    this._baseStance();
    this._poseState(st, t);
    this._poseIdle(st, t);

    if (this._gesture) {
      var gp = (t - this._gestureAt) / (this._gestureDur || 1.2);
      if (gp >= 1) this._gesture = '';
      else this._poseGesture(this._gesture, t, gp);
    }

    // lip sync
    var open = 0, wide = 0;
    if (this._speaking) {
      var el = performance.now() - this._speechAt;
      while (this._si < this._seq.length && el > this._seq[this._si].at + this._seq[this._si].dur) this._si++;
      var s = this._seq[this._si];
      if (s && el >= s.at) {
        var a = (el - s.at) / 60;
        var b = (s.at + s.dur - el) / 70;
        var k = clamp(Math.min(a, b), 0, 1);
        open = s.open * k * 0.92;
        wide = s.wide * k;
      } else if (this._si >= this._seq.length) {
        this._speaking = false;
      }
    }
    if (mf) {
      mf.setValue('aa', open * (wide <= 0 ? 1 : 0.62));
      mf.setValue('oh', open * (wide < -0.1 ? 0.8 : 0));
      mf.setValue('ee', Math.max(0, wide) * open * 0.55);
    }

    // blink
    var bnow = performance.now();
    if (bnow > this._blinkAt) { this._blinkStart = bnow; this._blinkAt = bnow + 2100 + Math.random() * 3800; }
    var bt = (bnow - this._blinkStart) / 140;
    var blink = bt < 1 ? (bt < 0.5 ? bt * 2 : (1 - bt) * 2) : 0;
    if (mf) {
      mf.setValue('blink', clamp(blink, 0, 1));
      mf.setValue('happy', st === 'speaking' ? 0.28 : (st === 'listening' ? 0.16 : 0.06));
    }

    // gaze: drift when idle, lock on during conversation, look away thinking
    var tx = 0, ty = 0;
    if (st === 'thinking' || st === 'responding') { tx = -0.16; ty = 0.10; }
    else if (st === 'listening' || st === 'wake' || st === 'speaking') { tx = 0.02 * Math.sin(t * 0.7); ty = 0.01; }
    else { tx = 0.20 * Math.sin(t * 0.37); ty = 0.06 * Math.sin(t * 0.61 + 1); }
    this._gazeX = damp(this._gazeX, tx, 5, dt);
    this._gazeY = damp(this._gazeY, ty, 5, dt);
    if (this._look) {
      var d = this._gazeBase ? this._gazeBase.z : 2;
      this._look.position.set(this._gazeX * 0.5, this._headY - 0.02 + this._gazeY * 0.4, d);
    }

    if (this.vrm) this.vrm.update(dt);
  };

  EvoxaAvatar.prototype._poseIdle = function (st, t) {
    if (st === 'idle' || st === 'offline') {
      this._add('spine', Math.sin(t * 1.05) * 0.006, Math.sin(t * 0.47) * 0.008, 0);
      this._add('chest', Math.sin(t * 1.05 + 0.4) * 0.008, 0, 0);
      this._add('head', Math.sin(t * 0.63) * 0.014, Math.sin(t * 0.31) * 0.055, Math.sin(t * 0.47) * 0.014);
      this._add('hips', 0, Math.sin(t * 0.43) * 0.012, Math.sin(t * 0.86) * 0.005);
    } else if (st === 'listening' || st === 'wake') {
      this._add('head', Math.sin(t * 1.5) * 0.018, Math.sin(t * 0.75) * 0.035, 0.035 + Math.sin(t) * 0.018);
      this._add('chest', Math.sin(t * 1.2) * 0.006, 0, 0);
    } else if (st === 'thinking' || st === 'responding') {
      this._add('head', Math.sin(t * 1.25) * 0.025, 0.05 + Math.sin(t * 0.65) * 0.03, -0.04);
    } else if (st === 'speaking') {
      this._add('head', Math.sin(t * 2.3) * 0.022, Math.sin(t * 1.05) * 0.05, Math.sin(t * 1.6) * 0.02);
      this._add('chest', 0, Math.sin(t * 1.3) * 0.018, 0);
      this._add('leftUpperArm', 0, 0, Math.sin(t * 1.5) * 0.02);
    }
    // weight shift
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
