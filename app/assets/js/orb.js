/* Evoxa core visualizer — layered arc-reactor HUD rendered on 2D canvas. */
(function () {
  'use strict';

  var ACCENTS = {
    cyan: { a: '#22d3ee', b: '#67e8f9', c: '#0891b2', glow: '34,211,238' },
    violet: { a: '#a78bfa', b: '#c4b5fd', c: '#7c3aed', glow: '167,139,250' },
    emerald: { a: '#34d399', b: '#6ee7b7', c: '#059669', glow: '52,211,153' },
    amber: { a: '#fbbf24', b: '#fde68a', c: '#d97706', glow: '251,191,36' },
    rose: { a: '#fb7185', b: '#fda4af', c: '#e11d48', glow: '251,113,133' }
  };

  function Orb(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.state = 'idle';
    this.level = 0;
    this.target = 0;
    this.accent = ACCENTS.cyan;
    this.dpr = 1;
    this.w = 0;
    this.h = 0;
    this.t = 0;
    this.particles = [];
    this.running = false;
    this.last = 0;
    this.onGrid = true;
  }

  Orb.prototype.init = function () {
    var self = this;
    this.resize();
    this.seedParticles();
    window.addEventListener('resize', function () { self.resize(); });
    if (window.ResizeObserver) {
      new ResizeObserver(function () { self.resize(); }).observe(this.canvas.parentElement);
    }
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) self.stop(); else self.start();
    });
    this.start();
  };

  Orb.prototype.seedParticles = function () {
    this.particles = [];
    for (var i = 0; i < 46; i++) {
      this.particles.push({
        a: Math.random() * Math.PI * 2,
        r: 0.32 + Math.random() * 0.62,
        s: (Math.random() - 0.5) * 0.14,
        z: 0.2 + Math.random() * 0.8,
        tw: Math.random() * Math.PI * 2
      });
    }
  };

  Orb.prototype.resize = function () {
    var rect = this.canvas.parentElement.getBoundingClientRect();
    var dpr = Math.min(window.devicePixelRatio || 1, 2.2);
    this.dpr = dpr;
    this.w = Math.max(1, Math.round(rect.width));
    this.h = Math.max(1, Math.round(rect.height));
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.canvas.style.width = this.w + 'px';
    this.canvas.style.height = this.h + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  Orb.prototype.setAccent = function (name) {
    this.accent = ACCENTS[name] || ACCENTS.cyan;
  };

  Orb.prototype.setState = function (state) {
    this.state = state || 'idle';
  };

  Orb.prototype.setLevel = function (v) {
    this.target = Math.max(0, Math.min(1, v || 0));
  };

  Orb.prototype.start = function () {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    var self = this;
    function frame(now) {
      if (!self.running) return;
      var dt = Math.min(64, now - self.last);
      self.last = now;
      self.t += dt / 1000;
      self.level += (self.target - self.level) * 0.14;
      self.draw(now);
      self.frame = requestAnimationFrame(frame);
    }
    this.frame = requestAnimationFrame(frame);
  };

  Orb.prototype.stop = function () {
    this.running = false;
    if (this.frame) cancelAnimationFrame(this.frame);
  };

  Orb.prototype.draw = function (now) {
    var ctx = this.ctx;
    var w = this.w, h = this.h;
    var cx = w / 2, cy = h * 0.52;
    var base = Math.min(w, h) * 0.34;
    var t = this.t;
    var state = this.state;
    var lvl = this.level;
    var col = this.accent;

    var speed = 1;
    var bright = 0.55;
    if (state === 'listening') { speed = 1.5; bright = 0.85; }
    else if (state === 'thinking') { speed = 2.6; bright = 0.9; }
    else if (state === 'responding') { speed = 2.1; bright = 0.95; }
    else if (state === 'speaking') { speed = 1.35; bright = 1; }
    else if (state === 'error') { speed = 0.6; bright = 0.9; }
    else if (state === 'offline') { speed = 0.5; bright = 0.5; }

    ctx.clearRect(0, 0, w, h);

    // ambient halo
    var halo = ctx.createRadialGradient(cx, cy, base * 0.1, cx, cy, base * 2.2);
    halo.addColorStop(0, 'rgba(' + col.glow + ',' + (0.16 * bright) + ')');
    halo.addColorStop(0.45, 'rgba(' + col.glow + ',' + (0.05 * bright) + ')');
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);

    // dust particles
    for (var p = 0; p < this.particles.length; p++) {
      var q = this.particles[p];
      var ang = q.a + t * q.s * speed;
      var rad = base * q.r * (1 + Math.sin(t * 0.5 + q.tw) * 0.04);
      var px = cx + Math.cos(ang) * rad;
      var py = cy + Math.sin(ang) * rad * 0.92;
      var alpha = (0.18 + 0.5 * Math.abs(Math.sin(t * 0.9 + q.tw))) * q.z * bright;
      ctx.beginPath();
      ctx.arc(px, py, 0.7 + q.z * 1.3, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(' + col.glow + ',' + alpha + ')';
      ctx.fill();
    }

    ctx.save();
    ctx.translate(cx, cy);

    // outer dashed ring
    ctx.save();
    ctx.rotate(t * 0.08 * speed);
    ctx.strokeStyle = 'rgba(' + col.glow + ',' + (0.24 * bright) + ')';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 10]);
    ctx.beginPath();
    ctx.arc(0, 0, base * 1.62, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // segmented outer arcs
    var arcs = [
      { r: 1.5, from: 0.1, len: 0.85, sp: 0.16, w: 2.2, a: 0.7 },
      { r: 1.42, from: 2.1, len: 0.55, sp: -0.22, w: 1.4, a: 0.4 },
      { r: 1.28, from: 3.6, len: 1.1, sp: 0.1, w: 1.2, a: 0.55 },
      { r: 1.2, from: 5.1, len: 0.38, sp: -0.34, w: 3, a: 0.5 }
    ];
    for (var k = 0; k < arcs.length; k++) {
      var A = arcs[k];
      ctx.save();
      ctx.rotate(t * A.sp * speed + A.from);
      ctx.beginPath();
      ctx.arc(0, 0, base * A.r, 0, A.len);
      ctx.strokeStyle = 'rgba(' + col.glow + ',' + (A.a * bright) + ')';
      ctx.lineWidth = A.w;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // tick ring
    ctx.save();
    ctx.rotate(-t * 0.05 * speed);
    var ticks = 72;
    for (var i = 0; i < ticks; i++) {
      var a = (i / ticks) * Math.PI * 2;
      var long = i % 6 === 0;
      var r1 = base * (long ? 1.11 : 1.13);
      var r2 = base * 1.15;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
      ctx.strokeStyle = 'rgba(' + col.glow + ',' + ((long ? 0.45 : 0.17) * bright) + ')';
      ctx.lineWidth = long ? 1.4 : 0.8;
      ctx.stroke();
    }
    ctx.restore();

    // waveform ring
    var bars = 96;
    var active = state === 'listening' || state === 'speaking' || state === 'responding';
    var amp = state === 'speaking'
      ? 0.5 + 0.5 * Math.sin(t * 6.5)
      : state === 'listening' || state === 'responding' ? lvl : 0.06;
    var waveR = base * 0.99;
    ctx.save();
    for (var b = 0; b < bars; b++) {
      var ba = (b / bars) * Math.PI * 2;
      var wave = Math.sin(b * 0.52 + t * (state === 'thinking' ? 4 : 2.4));
      var wave2 = Math.sin(b * 0.19 - t * 1.7);
      var m = 0.35 + 0.65 * Math.abs(wave * 0.6 + wave2 * 0.4);
      var len = base * 0.035 + base * 0.12 * amp * m;
      var inner = waveR - len;
      var alpha = active ? 0.35 + 0.55 * m : 0.16 + 0.12 * m;
      ctx.beginPath();
      ctx.moveTo(Math.cos(ba) * inner, Math.sin(ba) * inner);
      ctx.lineTo(Math.cos(ba) * waveR, Math.sin(ba) * waveR);
      ctx.strokeStyle = 'rgba(' + col.glow + ',' + (alpha * bright) + ')';
      ctx.lineWidth = 1.5;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    ctx.restore();

    // inner ring
    ctx.save();
    ctx.rotate(t * 0.5 * speed);
    ctx.beginPath();
    ctx.arc(0, 0, base * 0.74, 0.2, Math.PI * 1.15);
    ctx.strokeStyle = 'rgba(' + col.b + ',' + (0.5 * bright) + ')';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, base * 0.66, Math.PI * 1.25, Math.PI * 2.05);
    ctx.strokeStyle = 'rgba(' + col.glow + ',' + (0.3 * bright) + ')';
    ctx.stroke();
    ctx.restore();

    // core
    var pulse = state === 'thinking' ? 0.55 + 0.45 * Math.sin(t * 5) : 0.5 + 0.5 * Math.sin(t * 1.6);
    var coreR = base * (0.36 + 0.03 * pulse + 0.09 * amp);
    var core = ctx.createRadialGradient(0, 0, 0, 0, 0, coreR * 1.5);
    core.addColorStop(0, 'rgba(255,255,255,' + (0.5 + 0.35 * bright) + ')');
    core.addColorStop(0.28, 'rgba(' + col.b + ',' + (0.55 + 0.3 * bright) + ')');
    core.addColorStop(0.65, 'rgba(' + col.a + ',' + (0.22 * bright) + ')');
    core.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(0, 0, coreR * 1.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, 0, coreR * 0.55, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,' + (0.72 + 0.2 * pulse) + ')';
    ctx.fill();

    // horizon line
    ctx.restore();

    // scanning sweep
    if (state !== 'idle' && state !== 'offline') {
      var sweep = ctx.createLinearGradient(0, cy - base, 0, cy + base);
      var sy = cy - base * 1.3 + ((t * 70) % (base * 2.6));
      sweep.addColorStop(0, 'rgba(' + col.glow + ',0)');
      sweep.addColorStop(0.5, 'rgba(' + col.glow + ',0.05)');
      sweep.addColorStop(1, 'rgba(' + col.glow + ',0)');
      ctx.fillStyle = sweep;
      ctx.fillRect(cx - base * 1.7, sy, base * 3.4, 2);
    }
  };

  window.EvoxaOrb = Orb;
  window.EvoxaAccents = ACCENTS;
})();
