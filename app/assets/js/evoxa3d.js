/* Evoxa 3D presence — a stylized holographic companion rendered with WebGL.
 *
 * Entirely procedural: no model download, no network. A small hierarchy of
 * meshes acts as a face/body rig, so Evoxa can blink, look around, lip-sync to
 * her own speech, lean in while listening, think, nod and gesture.
 *
 * Public API (mirrors EvoxaOrb so the app can swap the two):
 *   new EvoxaAvatar(canvas) -> init() : boolean
 *   setState(name) | setAccent(name) | setLevel(0..1)
 *   speak(text) | stopSpeak() | gesture(name) | dispose()
 */
(function () {
  'use strict';

  var T = window.THREE;
  var DEG = Math.PI / 180;

  var PALETTES = {
    cyan:    { key: 0x6ceeff, deep: 0x0aa6c2, soft: 0xc8fbff },
    violet:  { key: 0xc3a6ff, deep: 0x7a5cff, soft: 0xe9ddff },
    emerald: { key: 0x74ffce, deep: 0x12b98c, soft: 0xd0ffec },
    amber:   { key: 0xffd27a, deep: 0xe09a2a, soft: 0xffefc4 },
    rose:    { key: 0xffa2be, deep: 0xe0517a, soft: 0xffdbe5 }
  };

  var SKIN = 0xead6d0;
  var SKIN_SHADE = 0xdcbdb8;
  var HAIR = 0x122a3b;
  var HAIR_LIGHT = 0x1d4360;
  var JACKET = 0x0f1b29;
  var JACKET_LIGHT = 0x16283b;
  var ROSE = 0xb9606f;

  // ------------------------------------------------------------- utilities

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function damp(a, b, k, dt) { return lerp(a, b, 1 - Math.exp(-k * dt)); }

  function radialTexture(inner, outer) {
    var c = document.createElement('canvas');
    c.width = c.height = 128;
    var g = c.getContext('2d');
    var grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grd.addColorStop(0, inner);
    grd.addColorStop(0.35, outer);
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    var tex = new T.CanvasTexture(c);
    tex.needsUpdate = true;
    return tex;
  }

  function dotTexture() {
    var c = document.createElement('canvas');
    c.width = c.height = 64;
    var g = c.getContext('2d');
    var grd = g.createRadialGradient(32, 32, 0, 32, 32, 30);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.4, 'rgba(255,255,255,.65)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.arc(32, 32, 30, 0, Math.PI * 2);
    g.fill();
    var tex = new T.CanvasTexture(c);
    tex.needsUpdate = true;
    return tex;
  }

  function tube(points, radius, material, segments, closed) {
    var v = [];
    for (var i = 0; i < points.length; i++) {
      v.push(new T.Vector3(points[i][0], points[i][1], points[i][2]));
    }
    var curve = new T.CatmullRomCurve3(v, !!closed, 'catmullrom', 0.4);
    var geo = new T.TubeGeometry(curve, segments || 24, radius, 6, !!closed);
    return new T.Mesh(geo, material);
  }

  function lathe(profile, material, segments) {
    var pts = [];
    for (var i = 0; i < profile.length; i++) {
      pts.push(new T.Vector2(Math.max(0.0005, profile[i][0]), profile[i][1]));
    }
    var m = new T.Mesh(new T.LatheGeometry(pts, segments || 36), material);
    return m;
  }

  function ellipsoid(rx, ry, rz, material, w, h) {
    var m = new T.Mesh(new T.SphereGeometry(1, w || 24, h || 18), material);
    m.scale.set(rx, ry, rz);
    return m;
  }

  // ------------------------------------------------------------ lip sync

  var VISEME = {
    a: [0.95, 0.10], e: [0.62, 0.55], i: [0.38, 0.65], o: [0.86, -0.15],
    u: [0.55, -0.35], y: [0.42, 0.55]
  };

  function speechSequence(text) {
    var clean = String(text || '')
      .replace(/https?:\/\/\S+/g, ' link ')
      .replace(/[^\w\s.,!?;:'-]/g, ' ');
    var seq = [];
    var at = 0;
    var words = clean.split(/\s+/);
    for (var w = 0; w < words.length && seq.length < 620; w++) {
      var word = words[w].toLowerCase();
      if (!word) continue;
      var syl = word.match(/[^aeiouy]*[aeiouy]+[^aeiouy]*/g);
      if (!syl || !syl.length) syl = [word];
      for (var s = 0; s < syl.length; s++) {
        var chunk = syl[s];
        var vowel = (chunk.match(/[aeiouy]/) || ['a'])[0];
        var vm = VISEME[vowel] || [0.45, 0.2];
        var dur = clamp(92 + chunk.length * 20, 110, 225);
        // Opening consonants (m/b/p) briefly close the lips first.
        if (/^[mbp]/.test(chunk)) {
          seq.push({ at: at, dur: 52, open: 0.03, wide: 0.12 });
          at += 52;
        }
        seq.push({ at: at, dur: dur, open: vm[0], wide: vm[1] });
        at += dur;
      }
      var tail = /[.!?]$/.test(word) ? 320 : (/[,;:]$/.test(word) ? 210 : 92);
      at += tail;
    }
    if (!seq.length) seq.push({ at: 0, dur: 220, open: 0.4, wide: 0.1 });
    return seq;
  }

  // ---------------------------------------------------------------- avatar

  function EvoxaAvatar(canvas) {
    this.canvas = canvas;
    this.ok = false;
    this.state = 'idle';
    this.level = 0;
    this.targetLevel = 0;
    this.accent = PALETTES.cyan;
    this.accentName = 'cyan';
    this.raf = null;
    this.running = false;
    this.last = 0;
    this.clock = 0;
    this.speaking = false;
    this.seq = [];
    this.si = 0;
    this.speechStart = 0;
    this.nextBlink = 0;
    this.blinkStart = -1;
    this.gestureName = '';
    this.gestureUntil = 0;
    this.pose = {};
    this.actual = {};
    this.reduced = false;
    this.frameAcc = 0;
    this.dpr = 1;
    this.w = 1;
    this.h = 1;
  }

  EvoxaAvatar.prototype.init = function () {
    if (!T || !this.canvas || !T.WebGLRenderer) return false;
    try {
      this.reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      this.renderer = new T.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        alpha: true,
        powerPreference: 'low-power'
      });
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.outputEncoding = T.sRGBEncoding;
      this.renderer.toneMapping = T.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.12;

      this.scene = new T.Scene();
      this.camera = new T.PerspectiveCamera(28, 1, 0.05, 30);

      this.buildLights();
      this.buildAvatar();
      this.buildAura();
      this.resize();

      var self = this;
      this.onResize = function () { self.resize(); };
      window.addEventListener('resize', this.onResize);
      if (window.ResizeObserver) {
        this.ro = new ResizeObserver(this.onResize);
        this.ro.observe(this.canvas.parentElement);
      }
      this.onVis = function () {
        if (document.hidden) self.stop(); else self.start();
      };
      document.addEventListener('visibilitychange', this.onVis);

      this.ok = true;
      this.start();
      return true;
    } catch (e) {
      try { if (this.renderer) this.renderer.dispose(); } catch (ignored) { }
      this.renderer = null;
      this.ok = false;
      if (window.console) console.warn('Evoxa 3D unavailable', e);
      return false;
    }
  };

  // ------------------------------------------------------------- materials

  EvoxaAvatar.prototype.buildLights = function () {
    var scene = this.scene;
    scene.add(new T.AmbientLight(0x3a5a74, 0.85));

    var key = new T.DirectionalLight(0xa9f2ff, 1.35);
    key.position.set(1.6, 2.2, 2.4);
    scene.add(key);

    var rim = new T.DirectionalLight(0x4a7dff, 1.75);
    rim.position.set(-1.8, 1.4, -1.4);
    scene.add(rim);

    var warm = new T.PointLight(0xff9aa8, 0.55, 5, 2);
    warm.position.set(-0.35, 1.15, 1.35);
    scene.add(warm);

    this.keyLight = key;
    this.rimLight = rim;
    this.warmLight = warm;
    this.coreLight = new T.PointLight(this.accent.key, 0.0, 2.4, 2);
    this.coreLight.position.set(0, 1.08, 0.2);
    scene.add(this.coreLight);
  };

  EvoxaAvatar.prototype.acc = function (opts) {
    var o = Object.assign({
      color: 0xffffff, roughness: 0.55, metalness: 0.06, side: T.FrontSide
    }, opts || {});
    return new T.MeshStandardMaterial(o);
  };

  // -------------------------------------------------------------- geometry

  EvoxaAvatar.prototype.buildAvatar = function () {
    var self = this;
    var accent = this.accent;

    this.skinMat = this.acc({ color: SKIN, roughness: 0.62, metalness: 0.02, emissive: 0x2a1114, emissiveIntensity: 0.12 });
    this.skinShadeMat = this.acc({ color: SKIN_SHADE, roughness: 0.66, metalness: 0.02 });
    this.hairMat = this.acc({ color: HAIR, roughness: 0.42, metalness: 0.22, emissive: 0x04141d, emissiveIntensity: 0.5 });
    this.hairLightMat = this.acc({ color: HAIR_LIGHT, roughness: 0.38, metalness: 0.3, emissive: 0x062330, emissiveIntensity: 0.55 });
    this.jacketMat = this.acc({ color: JACKET, roughness: 0.48, metalness: 0.42, emissive: 0x02090f, emissiveIntensity: 0.5 });
    this.jacketLightMat = this.acc({ color: JACKET_LIGHT, roughness: 0.44, metalness: 0.5, emissive: 0x031019, emissiveIntensity: 0.6 });
    this.gloveMat = this.acc({ color: 0x0a141f, roughness: 0.5, metalness: 0.45 });
    this.eyeWhiteMat = this.acc({ color: 0xeaf7fa, roughness: 0.35, metalness: 0.1, emissive: 0x16323a, emissiveIntensity: 0.35 });
    this.darkMat = this.acc({ color: 0x081019, roughness: 0.5, metalness: 0.3 });
    this.lipMat = this.acc({ color: ROSE, roughness: 0.5, metalness: 0.05, emissive: 0x2a0c12, emissiveIntensity: 0.25 });
    this.mouthMat = this.acc({ color: 0x2a0b13, roughness: 0.8, metalness: 0 });

    this.seamMat = new T.MeshStandardMaterial({
      color: accent.key, emissive: accent.key, emissiveIntensity: 1.5,
      roughness: 0.3, metalness: 0.2
    });
    this.eyeMat = new T.MeshStandardMaterial({
      color: accent.key, emissive: accent.key, emissiveIntensity: 1.15,
      roughness: 0.2, metalness: 0.35
    });
    this.eyeRingMat = new T.MeshStandardMaterial({
      color: accent.deep, emissive: accent.deep, emissiveIntensity: 1.6,
      roughness: 0.35, metalness: 0.4
    });
    this.glowMat = new T.MeshBasicMaterial({
      color: accent.key, transparent: true, opacity: 0.55,
      blending: T.AdditiveBlending, depthWrite: false
    });

    var rig = new T.Group();
    this.rig = rig;
    this.scene.add(rig);

    // ---- hips / lower body
    var hips = new T.Group();
    hips.position.y = 0.86;
    rig.add(hips);
    this.hips = hips;

    var pelvis = lathe([[0.132, -0.06], [0.145, -0.02], [0.138, 0.015], [0.118, 0.045]], this.jacketMat, 28);
    pelvis.scale.z = 0.78;
    pelvis.material.side = T.DoubleSide;
    hips.add(pelvis);

    var skirt = new T.Mesh(new T.CylinderGeometry(0.145, 0.208, 0.17, 36, 1, true), this.jacketMat);
    skirt.position.y = -0.045;
    skirt.scale.z = 0.82;
    skirt.material.side = T.DoubleSide;
    hips.add(skirt);

    var hem = new T.Mesh(new T.TorusGeometry(0.203, 0.0032, 6, 64), this.seamMat);
    hem.rotation.x = Math.PI / 2;
    hem.position.y = -0.125;
    hem.scale.z = 0.82;
    hips.add(hem);

    for (var lg = 0; lg < 2; lg++) {
      var side = lg === 0 ? -1 : 1;
      var thigh = new T.Group();
      thigh.position.set(side * 0.068, -0.075, 0);
      thigh.rotation.z = side * -0.035;
      hips.add(thigh);
      var thighMesh = new T.Mesh(new T.CapsuleGeometry(0.048, 0.10, 6, 16), this.jacketMat);
      thighMesh.position.y = -0.075;
      thigh.add(thighMesh);
      var shin = new T.Mesh(new T.CapsuleGeometry(0.036, 0.12, 6, 14), this.jacketMat);
      shin.position.y = -0.22;
      thigh.add(shin);
      var boot = new T.Mesh(new T.BoxGeometry(0.075, 0.06, 0.13), this.gloveMat);
      boot.position.set(0, -0.315, 0.025);
      thigh.add(boot);
      var bootLine = new T.Mesh(new T.BoxGeometry(0.078, 0.006, 0.135), this.seamMat);
      bootLine.position.set(0, -0.345, 0.025);
      thigh.add(bootLine);
    }

    // ---- torso
    var torso = new T.Group();
    torso.position.y = 0.02;
    hips.add(torso);
    this.torso = torso;

    var torsoMesh = lathe([
      [0.106, 0.012], [0.111, 0.045], [0.116, 0.078], [0.126, 0.115],
      [0.139, 0.155], [0.148, 0.195], [0.156, 0.235], [0.161, 0.268],
      [0.163, 0.292], [0.153, 0.310], [0.124, 0.324], [0.084, 0.332]
    ], this.jacketMat, 40);
    torsoMesh.scale.z = 0.74;
    torsoMesh.material.side = T.DoubleSide;
    torso.add(torsoMesh);
    this.torsoMesh = torsoMesh;

    // inner shirt / chest panel
    var chestPanel = ellipsoid(0.108, 0.135, 0.052, this.jacketLightMat, 28, 20);
    chestPanel.position.set(0, 0.205, 0.055);
    torso.add(chestPanel);

    // glowing sternum emblem
    var emblem = new T.Mesh(new T.OctahedronGeometry(0.017, 0), this.eyeMat);
    emblem.position.set(0, 0.235, 0.108);
    emblem.scale.set(1, 1.45, 0.55);
    torso.add(emblem);
    this.emblem = emblem;

    var emblemRing = new T.Mesh(new T.TorusGeometry(0.032, 0.0018, 6, 40), this.seamMat);
    emblemRing.position.copy(emblem.position);
    emblemRing.position.z += 0.001;
    torso.add(emblemRing);
    this.emblemRing = emblemRing;

    // jacket seams
    var frontSeam = tube([
      [0, 0.035, 0.083], [0, 0.10, 0.093], [0, 0.17, 0.106],
      [0, 0.235, 0.121], [0, 0.30, 0.119]
    ], 0.0024, this.seamMat, 26);
    torso.add(frontSeam);

    var belt = new T.Mesh(new T.TorusGeometry(0.114, 0.0038, 6, 56), this.seamMat);
    belt.rotation.x = Math.PI / 2;
    belt.position.y = 0.052;
    belt.scale.z = 0.76;
    torso.add(belt);

    // collar
    var collar = new T.Mesh(new T.CylinderGeometry(0.062, 0.074, 0.055, 28, 1, true), this.jacketLightMat);
    collar.position.y = 0.327;
    collar.material.side = T.DoubleSide;
    torso.add(collar);
    var collarLine = new T.Mesh(new T.TorusGeometry(0.064, 0.0024, 6, 40), this.seamMat);
    collarLine.rotation.x = Math.PI / 2;
    collarLine.position.y = 0.352;
    torso.add(collarLine);

    // shoulder pads
    for (var sd = 0; sd < 2; sd++) {
      var s = sd === 0 ? -1 : 1;
      var pad = ellipsoid(0.056, 0.030, 0.050, this.jacketLightMat, 20, 14);
      pad.position.set(s * 0.158, 0.293, 0);
      pad.rotation.z = -s * 0.22;
      torso.add(pad);
      var padLine = new T.Mesh(new T.TorusGeometry(0.043, 0.0018, 6, 30), this.seamMat);
      padLine.position.set(s * 0.158, 0.293, 0.034);
      padLine.rotation.z = -s * 0.22;
      padLine.scale.set(1.15, 1, 0.6);
      torso.add(padLine);
    }

    // ---- neck
    var neck = new T.Group();
    neck.position.y = 0.31;
    torso.add(neck);
    this.neck = neck;

    var neckMesh = new T.Mesh(new T.CapsuleGeometry(0.040, 0.070, 6, 20), this.skinMat);
    neckMesh.position.y = 0.05;
    neck.add(neckMesh);

    var throatLine = new T.Mesh(new T.TorusGeometry(0.033, 0.0013, 5, 28, Math.PI), this.seamMat);
    throatLine.rotation.x = Math.PI / 2;
    throatLine.rotation.z = Math.PI;
    throatLine.position.set(0, 0.022, 0.026);
    neck.add(throatLine);

    // ---- head
    var head = new T.Group();
    head.position.y = 0.196;
    neck.add(head);
    this.head = head;

    var skull = lathe([
      [0.010, -0.112], [0.030, -0.107], [0.052, -0.096], [0.071, -0.078],
      [0.088, -0.054], [0.104, -0.022], [0.120, 0.016], [0.134, 0.056],
      [0.144, 0.096], [0.147, 0.128], [0.138, 0.156], [0.118, 0.176],
      [0.086, 0.190], [0.046, 0.198], [0.006, 0.202]
    ], this.skinMat, 44);

    // Flatten the front of the skull into a soft face plane. A pure sphere of
    // revolution curves away too fast for flat eye and mouth meshes to sit on.
    var sg = skull.geometry;
    var sp = sg.attributes.position;
    for (var vi = 0; vi < sp.count; vi++) {
      var vz = sp.getZ(vi);
      if (vz > 0.088) sp.setZ(vi, 0.088 + (vz - 0.088) * 0.05);
    }
    sp.needsUpdate = true;
    sg.computeVertexNormals();

    skull.material.side = T.DoubleSide;
    head.add(skull);
    this.skull = skull;

    // ears
    for (var er = 0; er < 2; er++) {
      var es = er === 0 ? -1 : 1;
      var ear = ellipsoid(0.016, 0.028, 0.021, this.skinShadeMat, 14, 10);
      ear.position.set(es * 0.120, -0.008, -0.004);
      head.add(ear);
    }

    this.buildFace(head);
    this.buildHair(head);

    // ---- arms
    this.arms = {};
    for (var ar = 0; ar < 2; ar++) {
      var as = ar === 0 ? -1 : 1;
      var key = as < 0 ? 'L' : 'R';
      var sh = new T.Group();
      sh.position.set(as * 0.164, 0.284, 0);
      sh.rotation.z = as * 0.11;
      sh.rotation.x = 0.02;
      torso.add(sh);

      var upper = new T.Mesh(new T.CapsuleGeometry(0.034, 0.115, 6, 16), this.jacketMat);
      upper.position.y = -0.078;
      sh.add(upper);

      var band = new T.Mesh(new T.TorusGeometry(0.033, 0.0018, 5, 24), this.seamMat);
      band.rotation.x = Math.PI / 2;
      band.position.y = -0.04;
      sh.add(band);

      var el = new T.Group();
      el.position.y = -0.148;
      el.rotation.x = -0.12;
      sh.add(el);

      var elbow = ellipsoid(0.035, 0.038, 0.035, this.jacketLightMat, 16, 12);
      el.add(elbow);

      var fore = new T.Mesh(new T.CapsuleGeometry(0.029, 0.105, 6, 14), this.jacketMat);
      fore.position.y = -0.072;
      el.add(fore);

      var cuff = new T.Mesh(new T.TorusGeometry(0.028, 0.0022, 5, 26), this.seamMat);
      cuff.rotation.x = Math.PI / 2;
      cuff.position.y = -0.128;
      el.add(cuff);

      var hand = new T.Group();
      hand.position.y = -0.142;
      el.add(hand);

      var palm = ellipsoid(0.03, 0.042, 0.019, this.gloveMat, 16, 12);
      palm.position.y = -0.026;
      hand.add(palm);

      for (var fg = 0; fg < 4; fg++) {
        var finger = new T.Mesh(new T.CapsuleGeometry(0.0055, 0.026, 4, 8), this.gloveMat);
        finger.position.set((fg - 1.5) * 0.012, -0.075, 0.002);
        finger.rotation.x = -0.12;
        hand.add(finger);
      }
      var thumb = new T.Mesh(new T.CapsuleGeometry(0.006, 0.022, 4, 8), this.gloveMat);
      thumb.position.set(as * -0.026, -0.045, 0.012);
      thumb.rotation.z = as * 0.65;
      hand.add(thumb);

      this.arms[key] = { shoulder: sh, elbow: el, hand: hand, baseZ: as * 0.09 };
    }

    // relaxed default
    this.pose = {
      headX: 0.015, headY: 0, headZ: 0, neckX: 0.01, neckZ: 0,
      chestX: 0, chestZ: 0, eyeOpen: 1, gazeX: 0, gazeY: 0,
      brow: 0, smile: 0.2, mouthOpen: 0, mouthWide: 0.1,
      shLX: 0.02, shLZ: -0.09, elLX: -0.12, shRX: 0.02, shRZ: 0.09, elRX: -0.12,
      handLZ: 0, handRZ: 0
    };
    this.actual = Object.assign({}, this.pose);
  };

  // ------------------------------------------------------------------ face

  EvoxaAvatar.prototype.buildFace = function (head) {
    var faceZ = 0.0925;   // eye plane, just proud of the flattened skull front
    var mouthZ = 0.0865;

    this.eyes = {};
    this.brows = {};
    this.lids = {};

    // soft cheek / lower-face volume so lips sit on a surface, not in the air
    var muzzle = ellipsoid(0.072, 0.046, 0.030, this.skinMat, 24, 16);
    muzzle.name = 'muzzle';
    muzzle.position.set(0, -0.058, 0.056);
    head.add(muzzle);

    for (var i = 0; i < 2; i++) {
      var side = i === 0 ? -1 : 1;
      var key = side < 0 ? 'L' : 'R';

      var eye = new T.Group();
      eye.position.set(side * 0.058, 0.014, faceZ);
      eye.rotation.y = side * 0.12;
      head.add(eye);

      var face = new T.Group();
      eye.add(face);

      var sclera = new T.Mesh(new T.CircleGeometry(0.0305, 28), this.eyeWhiteMat);
      sclera.name = 'sclera' + key;
      sclera.scale.set(1.12, 0.8, 1);
      face.add(sclera);

      var look = new T.Group();
      face.add(look);

      var iris = new T.Mesh(new T.CircleGeometry(0.0168, 28), this.eyeMat);
      iris.name = 'iris' + key;
      iris.position.z = 0.0016;
      look.add(iris);

      var irisRing = new T.Mesh(new T.RingGeometry(0.0150, 0.0172, 28), this.eyeRingMat);
      irisRing.position.z = 0.0018;
      look.add(irisRing);

      var pupil = new T.Mesh(new T.CircleGeometry(0.0077, 22), this.darkMat);
      pupil.name = 'pupil' + key;
      pupil.position.z = 0.0024;
      look.add(pupil);

      var glint = new T.Mesh(new T.CircleGeometry(0.0046, 14), new T.MeshBasicMaterial({ color: 0xffffff }));
      glint.name = 'glint' + key;
      glint.position.set(-0.006, 0.007, 0.0030);
      look.add(glint);

      var glint2 = new T.Mesh(new T.CircleGeometry(0.0022, 10), new T.MeshBasicMaterial({ color: 0xd8f7ff, transparent: true, opacity: 0.8 }));
      glint2.name = 'glint2' + key;
      glint2.position.set(0.007, -0.006, 0.0029);
      look.add(glint2);

      var lash = tube([
        [-0.036, 0.017, 0.003], [-0.020, 0.026, 0.003], [0.006, 0.029, 0.003],
        [0.028, 0.023, 0.003], [0.041, 0.011, 0.002]
      ], 0.0026, this.darkMat, 18);
      lash.name = 'lash' + key;
      face.add(lash);

      var lowerLash = tube([
        [-0.031, -0.015, 0.002], [-0.008, -0.021, 0.002], [0.020, -0.017, 0.002]
      ], 0.0011, this.darkMat, 12);
      lowerLash.material = new T.MeshBasicMaterial({ color: 0x2a1a20, transparent: true, opacity: 0.55 });
      face.add(lowerLash);

      var lid = ellipsoid(0.042, 0.0085, 0.006, this.skinMat, 20, 14);
      lid.name = 'lid' + key;
      lid.position.set(0, 0.040, 0.006);
      eye.add(lid);

      var brow = tube([
        [-0.034, 0, 0], [-0.012, 0.008, 0], [0.012, 0.008, 0], [0.034, 0.001, 0]
      ], 0.0026, this.hairLightMat, 16);
      brow.position.set(side * 0.058, 0.062, 0.0945);
      brow.rotation.y = side * 0.12;
      head.add(brow);

      this.eyes[key] = { root: eye, face: face, look: look, lid: lid };
      this.brows[key] = brow;
      this.lids[key] = lid;
    }

    // nose
    var nose = ellipsoid(0.009, 0.015, 0.010, this.skinShadeMat, 14, 10);
    nose.name = 'nose';
    nose.position.set(0, -0.030, 0.0935);
    nose.rotation.x = 0.2;
    head.add(nose);

    var noseTip = ellipsoid(0.006, 0.006, 0.006, this.skinMat, 10, 8);
    noseTip.position.set(0, -0.038, 0.101);
    head.add(noseTip);

    // mouth assembly: upper lip stays with the head, the jaw carries the lower
    var mouth = new T.Group();
    mouth.position.set(0, -0.070, mouthZ);
    head.add(mouth);
    this.mouth = mouth;

    this.cavity = new T.Mesh(new T.CircleGeometry(0.0235, 28), this.mouthMat);
    this.cavity.name = 'cavity';
    this.cavity.scale.set(1, 0.10, 1);
    this.cavity.position.z = 0.001;
    mouth.add(this.cavity);

    var tongue = ellipsoid(0.012, 0.005, 0.0025, new T.MeshStandardMaterial({ color: 0x8e3d4c, roughness: 0.8 }), 12, 8);
    tongue.name = 'tongue';
    tongue.position.set(0, -0.002, 0.0008);
    mouth.add(tongue);
    this.tongue = tongue;

    var upperLip = tube([
      [-0.026, 0.002, 0.004], [-0.012, 0.007, 0.005], [0.012, 0.007, 0.005], [0.026, 0.002, 0.004]
    ], 0.0026, this.lipMat, 18);
    upperLip.name = 'upperLip';
    upperLip.position.y = 0.004;
    mouth.add(upperLip);
    this.upperLip = upperLip;

    var jaw = new T.Group();
    jaw.position.set(0, -0.052, 0.020);
    head.add(jaw);
    this.jaw = jaw;

    var lowerLip = tube([
      [-0.024, 0, 0], [-0.010, -0.005, 0], [0.010, -0.005, 0], [0.024, 0, 0]
    ], 0.003, this.lipMat, 18);
    lowerLip.name = 'lowerLip';
    lowerLip.position.set(0, -0.020, 0.0665);
    jaw.add(lowerLip);
    this.lowerLip = lowerLip;

    // soft blush
    var blushTex = radialTexture('rgba(255,150,170,.55)', 'rgba(255,120,150,.10)');
    this.blushMat = new T.SpriteMaterial({ map: blushTex, transparent: true, opacity: 0.34, depthWrite: false, blending: T.AdditiveBlending });
    for (var b = 0; b < 2; b++) {
      var bs = b === 0 ? -1 : 1;
      var blush = new T.Sprite(this.blushMat);
      blush.position.set(bs * 0.072, -0.036, 0.086);
      blush.scale.set(0.070, 0.046, 1);
      head.add(blush);
    }

    // faint android seam above the right brow
    var temple = tube([
      [0.080, 0.074, 0.0995], [0.098, 0.056, 0.0945], [0.111, 0.032, 0.0880]
    ], 0.0011, this.seamMat, 14);
    head.add(temple);
  };

  // ------------------------------------------------------------------ hair

  EvoxaAvatar.prototype.buildHair = function (head) {
    var crown = new T.Mesh(
      new T.SphereGeometry(0.166, 44, 26, 0, Math.PI * 2, 0, Math.PI * 0.435),
      this.hairMat
    );
    crown.name = 'hairCrown';
    // Keep the fringe from ballooning out over the face.
    var cg = crown.geometry;
    var cp = cg.attributes.position;
    for (var ci = 0; ci < cp.count; ci++) {
      var cz = cp.getZ(ci);
      if (cz > 0.118) cp.setZ(ci, 0.118 + (cz - 0.118) * 0.12);
    }
    cp.needsUpdate = true;
    cg.computeVertexNormals();
    crown.position.set(0, 0.046, -0.012);
    crown.scale.set(1.0, 1.05, 1.0);
    head.add(crown);

    var back = new T.Mesh(
      new T.SphereGeometry(0.171, 36, 28, Math.PI, Math.PI, Math.PI * 0.10, Math.PI * 0.74),
      this.hairMat
    );
    back.position.set(0, -0.004, -0.012);
    back.scale.set(1.02, 1.04, 1.0);
    head.add(back);

    // bangs: flattened tapered locks across the forehead
    var bangSpec = [
      [-0.118, 0.136, 0.058, -0.14, 0.026, 0.097],
      [-0.090, 0.142, 0.068, -0.10, 0.029, 0.105],
      [-0.060, 0.146, 0.074, -0.06, 0.031, 0.110],
      [-0.030, 0.148, 0.079, -0.02, 0.033, 0.113],
      [0.000, 0.147, 0.072, 0.01, 0.033, 0.114],
      [0.032, 0.149, 0.081, 0.04, 0.033, 0.113],
      [0.062, 0.145, 0.072, 0.08, 0.031, 0.109],
      [0.092, 0.141, 0.066, 0.12, 0.029, 0.103],
      [0.118, 0.135, 0.056, 0.16, 0.026, 0.095]
    ];
    for (var i = 0; i < bangSpec.length; i++) {
      var b = bangSpec[i];
      var cone = new T.Mesh(new T.ConeGeometry(b[4], b[2], 7), i % 2 ? this.hairLightMat : this.hairMat);
      cone.position.set(b[0], b[1] - b[2] * 0.5, b[5] - Math.abs(b[0]) * 0.06);
      cone.rotation.z = Math.PI + b[3];
      cone.rotation.x = -0.20;
      cone.scale.z = 0.46;
      head.add(cone);
    }

    // side locks
    for (var s = 0; s < 2; s++) {
      var side = s === 0 ? -1 : 1;
      var lock = new T.Mesh(new T.CylinderGeometry(0.027, 0.006, 0.30, 12), this.hairMat);
      lock.position.set(side * 0.152, -0.072, 0.038);
      lock.rotation.z = side * 0.055;
      lock.rotation.x = -0.04;
      lock.scale.z = 0.7;
      head.add(lock);

      var lock2 = new T.Mesh(new T.CylinderGeometry(0.016, 0.003, 0.23, 9), this.hairLightMat);
      lock2.position.set(side * 0.128, -0.048, 0.080);
      lock2.rotation.z = side * 0.10;
      lock2.scale.z = 0.62;
      head.add(lock2);

      var strand = tube([
        [side * 0.159, 0.062, 0.046], [side * 0.164, -0.03, 0.058], [side * 0.171, -0.17, 0.040]
      ], 0.0012, this.seamMat, 14);
      head.add(strand);
    }

    // high ponytail
    var tail = new T.Group();
    tail.position.set(0, 0.10, -0.128);
    tail.rotation.x = -0.22;
    head.add(tail);
    this.ponytail = tail;

    var tie = new T.Mesh(new T.TorusGeometry(0.036, 0.007, 8, 24), this.eyeRingMat);
    tie.rotation.x = Math.PI / 2;
    tie.position.y = 0.005;
    tail.add(tie);

    this.tailSegs = [];
    var segs = [
      [0.055, -0.010, -0.005], [0.050, -0.062, -0.022], [0.042, -0.115, -0.037],
      [0.033, -0.165, -0.045], [0.024, -0.210, -0.047], [0.014, -0.248, -0.042]
    ];
    for (var t = 0; t < segs.length; t++) {
      var seg = ellipsoid(segs[t][0], 0.045, segs[t][0] * 0.9,
        t % 2 ? this.hairLightMat : this.hairMat, 18, 14);
      seg.position.set(0, segs[t][1], segs[t][2]);
      tail.add(seg);
      this.tailSegs.push(seg);
    }

    var tailStrand = tube([
      [0.012, 0.02, 0], [0.018, -0.07, -0.03], [0.020, -0.15, -0.05], [0.012, -0.24, -0.045]
    ], 0.0011, this.seamMat, 22);
    tail.add(tailStrand);
    var tailStrand2 = tube([
      [-0.014, 0.02, 0], [-0.022, -0.08, -0.035], [-0.020, -0.17, -0.05], [-0.010, -0.245, -0.04]
    ], 0.0009, this.seamMat, 22);
    tail.add(tailStrand2);
  };

  // ------------------------------------------------------------------ aura

  EvoxaAvatar.prototype.buildAura = function () {
    var accent = this.accent;

    this.halo = new T.Group();
    this.halo.position.set(0, 1.40, -0.30);
    this.scene.add(this.halo);

    this.haloRing = new T.Mesh(new T.RingGeometry(0.315, 0.318, 120), this.glowMat.clone());
    this.haloRing.material.opacity = 0.35;
    this.halo.add(this.haloRing);

    this.haloArc = new T.Mesh(new T.RingGeometry(0.375, 0.3775, 96, 1, 0, Math.PI * 1.28), this.glowMat.clone());
    this.haloArc.material.opacity = 0.55;
    this.halo.add(this.haloArc);

    var ticks = new T.Group();
    for (var i = 0; i < 36; i++) {
      var a = (i / 36) * Math.PI * 2;
      var len = i % 3 === 0 ? 0.028 : 0.012;
      var tick = new T.Mesh(new T.BoxGeometry(0.0016, len, 0.001), this.glowMat.clone());
      tick.material.opacity = i % 3 === 0 ? 0.42 : 0.22;
      tick.position.set(Math.cos(a) * 0.345, Math.sin(a) * 0.345, 0);
      tick.rotation.z = a - Math.PI / 2;
      ticks.add(tick);
    }
    this.haloTicks = ticks;
    this.halo.add(ticks);

    // background bloom
    var glowTex = radialTexture('rgba(120,240,255,.55)', 'rgba(20,120,150,.16)');
    this.glowSpriteMat = new T.SpriteMaterial({
      map: glowTex, color: accent.key, transparent: true, opacity: 0.55,
      depthWrite: false, blending: T.AdditiveBlending
    });
    var glow = new T.Sprite(this.glowSpriteMat);
    glow.position.set(0, 1.28, -0.85);
    glow.scale.set(2.7, 2.1, 1);
    this.scene.add(glow);
    this.glowSprite = glow;

    // orbiting particles
    this.particleCount = 90;
    var pos = new Float32Array(this.particleCount * 3);
    this.particleSeed = [];
    for (var p = 0; p < this.particleCount; p++) {
      var ang = Math.random() * Math.PI * 2;
      var rad = 0.24 + Math.random() * 0.34;
      var yy = 0.86 + Math.random() * 0.70;
      pos[p * 3] = Math.cos(ang) * rad;
      pos[p * 3 + 1] = yy;
      pos[p * 3 + 2] = Math.sin(ang) * rad * 0.55 - 0.10;
      this.particleSeed.push({ a: ang, r: rad, y: yy, s: 0.2 + Math.random() * 0.8, ph: Math.random() * 6.28 });
    }
    var pgeo = new T.BufferGeometry();
    pgeo.setAttribute('position', new T.BufferAttribute(pos, 3));
    this.particleMat = new T.PointsMaterial({
      color: accent.key, size: 0.012, map: dotTexture(), transparent: true,
      opacity: 0.75, depthWrite: false, blending: T.AdditiveBlending, sizeAttenuation: true
    });
    this.particles = new T.Points(pgeo, this.particleMat);
    this.scene.add(this.particles);

    // vertical scan ring
    this.scanMat = new T.MeshBasicMaterial({
      color: accent.key, transparent: true, opacity: 0.0,
      blending: T.AdditiveBlending, depthWrite: false
    });
    this.scan = new T.Mesh(new T.TorusGeometry(0.215, 0.0016, 5, 72), this.scanMat);
    this.scan.rotation.x = Math.PI / 2;
    this.scan.position.y = 1.0;
    this.scene.add(this.scan);
  };

  // --------------------------------------------------------------- resizing

  EvoxaAvatar.prototype.resize = function () {
    if (!this.renderer) return;
    var parent = this.canvas.parentElement || this.canvas;
    var w = Math.max(1, parent.clientWidth || parent.offsetWidth || 1);
    var h = Math.max(1, parent.clientHeight || parent.offsetHeight || 1);
    this.w = w;
    this.h = h;
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;

    // keep the head and shoulders in frame on every aspect ratio
    var half = 0.375;
    var dist = half / Math.tan((28 * DEG) / 2);
    this.camera.position.set(0, 1.295, dist);
    this.camera.lookAt(0, 1.295, 0);
    this.camera.updateProjectionMatrix();
  };

  // ------------------------------------------------------------------ state

  EvoxaAvatar.prototype.setState = function (state) {
    var s = state || 'idle';
    // The chat streams as "responding"; that is the same attentive, thinking
    // pose for her, then TTS switches her to "speaking" for lip sync.
    if (s === 'responding') s = 'thinking';
    this.state = s;
    this.stateAt = performance.now();
    this.gestureName = '';
  };

  EvoxaAvatar.prototype.setAccent = function (name) {
    var p = PALETTES[name] || PALETTES.cyan;
    this.accent = p;
    this.accentName = name;
    if (!this.ok) return;
    try {
      this.seamMat.color.setHex(p.key);
      this.seamMat.emissive.setHex(p.key);
      this.eyeMat.color.setHex(p.key);
      this.eyeMat.emissive.setHex(p.key);
      this.eyeRingMat.color.setHex(p.deep);
      this.eyeRingMat.emissive.setHex(p.deep);
      this.glowMat.color.setHex(p.key);
      this.haloRing.material.color.setHex(p.key);
      this.haloArc.material.color.setHex(p.key);
      this.haloTicks.children.forEach(function (m) { m.material.color.setHex(p.key); });
      this.particleMat.color.setHex(p.key);
      this.scanMat.color.setHex(p.key);
      this.glowSpriteMat.color.setHex(p.key);
      this.coreLight.color.setHex(p.key);
      this.rimLight.color.setHex(p.deep);
      this.keyLight.color.setHex(p.soft);
    } catch (e) { }
  };

  EvoxaAvatar.prototype.setLevel = function (v) {
    this.targetLevel = clamp(v || 0, 0, 1);
  };

  EvoxaAvatar.prototype.gesture = function (name) {
    this.gestureName = name || '';
    this.gestureUntil = performance.now() + 1600;
  };

  EvoxaAvatar.prototype.speak = function (text) {
    this.seq = speechSequence(text);
    this.si = 0;
    this.speechStart = performance.now() + 220;
    this.speaking = true;
  };

  EvoxaAvatar.prototype.stopSpeak = function () {
    this.speaking = false;
  };

  EvoxaAvatar.prototype.dispose = function () {
    this.stop();
    try {
      if (this.ro) this.ro.disconnect();
      window.removeEventListener('resize', this.onResize);
      document.removeEventListener('visibilitychange', this.onVis);
      this.scene.traverse(function (o) {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          if (Array.isArray(o.material)) o.material.forEach(function (m) { m.dispose(); });
          else o.material.dispose();
        }
      });
      if (this.renderer) this.renderer.dispose();
    } catch (e) { }
    this.ok = false;
  };

  // ---------------------------------------------------------------- runtime

  EvoxaAvatar.prototype.start = function () {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    var self = this;
    this.raf = requestAnimationFrame(function tick(now) {
      if (!self.running) return;
      self.raf = requestAnimationFrame(tick);
      self.frame(now);
    });
  };

  EvoxaAvatar.prototype.stop = function () {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = null;
  };

  EvoxaAvatar.prototype.facePose = function (now, dt) {
    var p = this.pose;
    var st = this.state;
    var t = this.clock;
    var speak = this.speaking;

    // baseline
    var headX = 0.012 + Math.sin(t * 0.7) * 0.008;
    var headY = Math.sin(t * 0.33) * 0.055;
    var headZ = Math.sin(t * 0.24) * 0.018;
    var neckX = 0.012;
    var neckZ = Math.sin(t * 0.29) * 0.012;
    var gazeX = Math.sin(t * 0.21) * 0.14;
    var gazeY = Math.sin(t * 0.27) * 0.035;
    var eyeOpen = 1;
    var brow = 0;
    var smile = 0.28;
    var shLX = 0.03, shLZ = -0.085, elLX = -0.14;
    var shRX = 0.03, shRZ = 0.085, elRX = -0.14;
    var handLZ = 0, handRZ = 0;

    if (st === 'listening') {
      neckX = -0.035;
      headX = -0.02;
      headZ = 0.075;
      headY = Math.sin(t * 0.55) * 0.025;
      gazeX = Math.sin(t * 0.9) * 0.06;
      gazeY = -0.02;
      brow = 0.55;
      smile = 0.34;
      shLX = -0.10; elLX = -0.55; shLZ = -0.16;
      handLZ = 0.15;
    } else if (st === 'thinking') {
      neckX = -0.055;
      headX = -0.105;
      headZ = -0.13;
      headY = 0.10 + Math.sin(t * 0.4) * 0.02;
      gazeX = 0.30;
      gazeY = 0.16;
      eyeOpen = 0.92;
      brow = 0.2;
      smile = 0.08;
      shRX = -0.42; shRZ = -0.28; elRX = -1.45; handRZ = 0.3;
      shLX = 0.02; elLX = -0.2;
    } else if (st === 'speaking') {
      headX = 0.02 + Math.sin(t * 2.1) * 0.018;
      headY = Math.sin(t * 0.9) * 0.07;
      headZ = Math.sin(t * 0.7) * 0.03;
      neckX = -0.01;
      gazeX = Math.sin(t * 0.5) * 0.12;
      gazeY = 0.02;
      brow = 0.35 + Math.sin(t * 1.6) * 0.15;
      smile = 0.5;
      shLX = -0.30 + Math.sin(t * 1.25) * 0.10;
      elLX = -0.95 - Math.sin(t * 1.1) * 0.12;
      shLZ = -0.24;
      shRX = -0.24 + Math.sin(t * 1.25 + 2.1) * 0.10;
      elRX = -0.88 - Math.sin(t * 1.1 + 1.7) * 0.12;
      shRZ = 0.24;
      handLZ = -0.2; handRZ = 0.2;
    } else if (st === 'wake') {
      neckX = -0.03;
      headX = -0.075;
      headZ = 0.10;
      headY = Math.sin(t * 1.1) * 0.03;
      eyeOpen = 1.12;
      brow = 0.9;
      smile = 0.8;
      gazeX = 0;
      gazeY = -0.02;
    } else if (st === 'error') {
      neckX = 0.03;
      headX = 0.09;
      headY = Math.sin(t * 7.5) * 0.10;
      headZ = 0;
      brow = -0.7;
      smile = -0.35;
      eyeOpen = 0.82;
      gazeX = -0.15;
    } else if (st === 'offline') {
      headX = 0.05;
      headY = Math.sin(t * 0.2) * 0.03;
      headZ = -0.02;
      eyeOpen = 0.9;
      smile = 0.12;
      brow = -0.15;
      gazeY = 0.10;
    }

    if (this.gestureName && now < this.gestureUntil) {
      var g = this.gestureName;
      var age = 1 - (this.gestureUntil - now) / 1600;
      var s = Math.sin(age * Math.PI);
      if (g === 'nod') { headX += s * 0.16; smile += s * 0.25; }
      else if (g === 'wave') {
        shRX = -0.15; shRZ = 2.05; elRX = -0.25;
        handRZ = Math.sin(now * 0.014) * 0.5;
        smile += s * 0.2; brow += s * 0.4;
      } else if (g === 'point') {
        shRX = -0.95; shRZ = 0.10; elRX = -0.15; brow += 0.3;
      } else if (g === 'shrug') {
        shLX = -0.2; shRX = -0.2; elLX = -0.7; elRX = -0.7;
        headZ += 0.05; brow += 0.4;
      } else if (g === 'listen') {
        headZ += 0.05; eyeOpen = 1.05;
      }
    }

    // lip sync
    var mouthOpen = 0, mouthWide = 0.12;
    if (speak && this.seq.length) {
      var stMs = now - this.speechStart;
      if (stMs < 0) {
        mouthOpen = 0;
      } else {
        while (this.si < this.seq.length && stMs > this.seq[this.si].at + this.seq[this.si].dur) this.si++;
        if (this.si < this.seq.length) {
          var e = this.seq[this.si];
          var local = clamp((stMs - e.at) / e.dur, 0, 1);
          var env = Math.sin(local * Math.PI);
          mouthOpen = e.open * (0.35 + 0.65 * env);
          mouthWide = 0.12 + e.wide * 0.5;
        } else {
          mouthOpen = 0.10 + 0.07 * Math.abs(Math.sin(t * 3.2));
          mouthWide = 0.15;
        }
      }
    }

    // blink
    var blink = 0;
    if (now > this.nextBlink && this.blinkStart < 0) {
      this.blinkStart = now;
      this.nextBlink = now + 2600 + Math.random() * 4200;
    }
    if (this.blinkStart >= 0) {
      var bt = (now - this.blinkStart) / 150;
      if (bt >= 1) {
        this.blinkStart = -1;
        if (Math.random() < 0.18) this.nextBlink = now + 220;
      } else {
        blink = Math.sin(bt * Math.PI);
      }
    }
    eyeOpen *= (1 - blink);

    if (this.reduced) {
      headY *= 0.4; headZ *= 0.4; gazeX *= 0.3; gazeY *= 0.3;
    }

    var tgt = {
      headX: headX, headY: headY, headZ: headZ,
      neckX: neckX, neckZ: neckZ,
      gazeX: gazeX, gazeY: gazeY, eyeOpen: eyeOpen,
      brow: brow, smile: smile,
      mouthOpen: mouthOpen, mouthWide: mouthWide,
      shLX: shLX, shLZ: shLZ, elLX: elLX,
      shRX: shRX, shRZ: shRZ, elRX: elRX,
      handLZ: handLZ, handRZ: handRZ
    };

    var a = this.actual;
    var k = this.speaking ? 16 : 9;
    for (var key in tgt) {
      if (!Object.prototype.hasOwnProperty.call(tgt, key)) continue;
      if (a[key] === undefined) a[key] = tgt[key];
      a[key] = damp(a[key], tgt[key], key === 'mouthOpen' ? 26 : k, dt);
    }

    // apply
    this.neck.rotation.x = a.neckX;
    this.neck.rotation.z = a.neckZ;
    this.head.rotation.x = a.headX;
    this.head.rotation.y = a.headY;
    this.head.rotation.z = a.headZ;

    var lookX = a.gazeX, lookY = -a.gazeY;
    this.eyes.L.look.rotation.y = lookX;
    this.eyes.R.look.rotation.y = lookX;
    this.eyes.L.look.rotation.x = lookY;
    this.eyes.R.look.rotation.x = lookY;

    var open = clamp(a.eyeOpen, 0.04, 1.2);
    var eo = clamp(open, 0, 1);
    this.eyes.L.face.scale.y = open;
    this.eyes.R.face.scale.y = open;
    var lidY = 0.045 - (1 - eo) * 0.031;
    this.eyes.L.lid.position.y = lidY;
    this.eyes.R.lid.position.y = lidY;
    this.eyes.L.lid.scale.y = 0.012 + (1 - eo) * 0.020;
    this.eyes.R.lid.scale.y = 0.012 + (1 - eo) * 0.020;

    this.brows.L.position.y = 0.062 + a.brow * 0.010;
    this.brows.R.position.y = 0.062 + a.brow * 0.010;
    this.brows.L.rotation.z = -a.brow * 0.10;
    this.brows.R.rotation.z = a.brow * 0.10;

    var mo = clamp(a.mouthOpen, 0, 1);
    this.jaw.rotation.x = 0.01 + mo * 0.12;
    this.cavity.scale.set(0.9 + a.mouthWide * 0.35, 0.08 + mo * 0.34, 1);
    this.cavity.position.y = -0.002 - mo * 0.004;
    this.tongue.position.y = -0.002 - mo * 0.005;
    this.tongue.scale.y = 0.005 * (1 + mo);
    this.upperLip.scale.x = 0.92 + a.mouthWide * 0.16;
    this.lowerLip.scale.x = 0.92 + a.mouthWide * 0.16;
    this.upperLip.position.y = 0.004 + (a.smile - 0.2) * 0.006;
    this.lowerLip.position.y = -0.020 - mo * 0.002 + (a.smile - 0.2) * 0.005;

    // arms
    var armL = this.arms.L, armR = this.arms.R;
    armL.shoulder.rotation.x = a.shLX;
    armL.shoulder.rotation.z = a.shLZ;
    armL.elbow.rotation.x = a.elLX;
    armL.hand.rotation.z = a.handLZ;
    armR.shoulder.rotation.x = a.shRX;
    armR.shoulder.rotation.z = a.shRZ;
    armR.elbow.rotation.x = a.elRX;
    armR.hand.rotation.z = a.handRZ;

    // breathing
    var breath = Math.sin(t * 1.25) * 0.5 + 0.5;
    this.torso.position.y = 0.02 + breath * 0.0025;
    this.torsoMesh.scale.y = 1 + breath * 0.004;
    this.skull.position.y = breath * 0.0012;
  };

  EvoxaAvatar.prototype.frame = function (now) {
    var dt = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;

    // 30 fps while idle, full rate while she is active. Saves battery.
    var idle = this.state === 'idle' || this.state === 'offline' || this.state === 'wake';
    this.frameAcc += dt;
    if (idle && !this.speaking && this.frameAcc < 1 / 30) return;
    this.frameAcc = 0;

    this.clock += dt;
    var t = this.clock;

    this.level = damp(this.level, this.targetLevel, 10, dt);

    this.facePose(now, dt);

    // aura motion
    this.halo.rotation.z += dt * (this.state === 'thinking' ? 0.30 : 0.075);
    this.haloArc.rotation.z -= dt * 0.12;
    this.haloTicks.rotation.z += dt * 0.05;
    this.haloRing.material.opacity = 0.26 + this.level * 0.3 + (this.speaking ? 0.10 * Math.sin(t * 8) : 0);
    this.haloArc.material.opacity = 0.4 + this.level * 0.25;

    var pulse = this.state === 'listening' ? 1 + this.level * 0.10 : 1 + 0.045 * Math.sin(t * 2.1);
    this.emblem.scale.set(pulse, 1.45 * pulse, 0.55);
    this.emblemRing.rotation.z += dt * 0.8;
    this.emblemRing.scale.setScalar(1 + (pulse - 1) * 1.2);

    this.coreLight.intensity = 0.35 + this.level * 0.7 + (this.speaking ? 0.25 : 0);
    this.glowSpriteMat.opacity = 0.42 + this.level * 0.22 + (this.speaking ? 0.05 : 0);

    // particles
    var pos = this.particles.geometry.attributes.position.array;
    var speed = this.state === 'thinking' ? 0.55 : (this.state === 'listening' ? 0.42 : 0.22);
    for (var i = 0; i < this.particleCount; i++) {
      var sd = this.particleSeed[i];
      sd.a += dt * speed * (0.4 + sd.s * 0.6);
      var yy = sd.y + Math.sin(t * 0.5 + sd.ph) * 0.03;
      pos[i * 3] = Math.cos(sd.a) * sd.r;
      pos[i * 3 + 1] = yy;
      pos[i * 3 + 2] = Math.sin(sd.a) * sd.r * 0.55 - 0.10;
    }
    this.particles.geometry.attributes.position.needsUpdate = true;
    this.particleMat.opacity = 0.45 + this.level * 0.3;

    // scan ring during listening / thinking / speaking
    var active = this.state === 'listening' || this.state === 'thinking' || this.speaking;
    var targetOp = active ? 0.20 : 0.05;
    this.scanMat.opacity = damp(this.scanMat.opacity, targetOp, 4, dt);
    if (active) {
      var phase = (t * 0.34) % 1;
      this.scan.position.y = 0.92 + phase * 0.62;
      this.scan.scale.setScalar(0.86 + Math.sin(phase * Math.PI) * 0.28);
    }

    // ponytail sway
    var sway = Math.sin(t * 1.1) * 0.035 + Math.sin(t * 0.47) * 0.02;
    this.ponytail.rotation.z = sway;
    this.ponytail.rotation.x = -0.22 + Math.sin(t * 0.8) * 0.02;
    for (var s = 0; s < this.tailSegs.length; s++) {
      this.tailSegs[s].rotation.z = Math.sin(t * 0.9 + s * 0.45) * 0.05;
    }

    // subtle body sway
    this.rig.rotation.z = Math.sin(t * 0.5) * 0.006;
    this.rig.position.y = Math.sin(t * 1.25) * 0.002;

    this.renderer.render(this.scene, this.camera);
  };

  window.EvoxaAvatar = EvoxaAvatar;
})();
