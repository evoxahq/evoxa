/* Evoxa presence visualizer — calm geometric kinetic-prism resonance used
   when the 3D companion is unavailable. Matches the EVOXA 7.2 identity. */
(function () {
  'use strict';

  var ACCENTS = {
    cyan: { a: '#38bdf8', b: '#bae6fd', c: '#0284c7', glow: '56,189,248' },
    violet: { a: '#8b5cf6', b: '#c4b5fd', c: '#4f46e5', glow: '139,92,246' },
    emerald: { a: '#34d399', b: '#a7f3d0', c: '#059669', glow: '52,211,153' },
    amber: { a: '#facc15', b: '#fef08a', c: '#ca8a04', glow: '250,204,21' },
    orange: { a: '#fb923c', b: '#fed7aa', c: '#ea580c', glow: '251,146,60' },
    coral: { a: '#f87171', b: '#fecaca', c: '#dc2626', glow: '248,113,113' },
    rose: { a: '#f472b6', b: '#fbcfe8', c: '#db2777', glow: '244,114,182' }
  };

  function Orb(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.state = 'idle';
    this.level = 0;
    this.target = 0;
    this.accent = ACCENTS.violet;
    this.dpr = 1;
    this.w = 0;
    this.h = 0;
    this.t = 0;
    this.running = false;
    this.last = 0;
  }

  Orb.prototype.init = function () {
    var self = this;
    this.resize();
    window.addEventListener('resize', function () { self.resize(); });
    if (window.ResizeObserver) {
      new ResizeObserver(function () { self.resize(); }).observe(this.canvas.parentElement);
    }
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) self.stop(); else self.start();
    });
    this.start();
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
    this.accent = ACCENTS[name] || ACCENTS.violet;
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

  Orb.prototype.draw = function () {
    var ctx = this.ctx;
    var w = this.w, h = this.h;
    var cx = w / 2, cy = h * 0.46;
    var base = Math.min(w, h) * 0.28;
    var t = this.t;
    var state = this.state;
    var col = this.accent;
    var active = state === 'listening' || state === 'speaking' || state === 'responding';
    var amp = state === 'speaking'
      ? 0.5 + 0.45 * Math.sin(t * 5.2)
      : active ? 0.35 + this.level * 0.65 : 0.10;
    var bright = state === 'error' ? 0.9 : state === 'offline' ? 0.55 : state === 'idle' ? 0.78 : 1.0;

    ctx.clearRect(0, 0, w, h);

    // Subtle ambient radial halo
    var halo = ctx.createRadialGradient(cx, cy, base * 0.1, cx, cy, base * 2.5);
    halo.addColorStop(0, 'rgba(' + col.glow + ',' + (0.20 * bright) + ')');
    halo.addColorStop(0.55, 'rgba(56,189,248,' + (0.07 * bright) + ')');
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.translate(cx, cy);
    var s = (base / 32) * (1 + amp * 0.06);
    ctx.scale(s, s);

    // Top Kinetic Prism Wing
    ctx.beginPath();
    ctx.moveTo(-30, -10);
    ctx.bezierCurveTo(-26, -30, -6, -38, 24, -32);
    ctx.lineTo(15, -20);
    ctx.bezierCurveTo(-4, -23, -15, -17, -18, -10);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56,189,248,' + (0.82 * bright) + ')';
    ctx.fill();

    // Bottom Kinetic Prism Wing
    ctx.beginPath();
    ctx.moveTo(-30, 10);
    ctx.bezierCurveTo(-26, 30, -6, 38, 24, 32);
    ctx.lineTo(15, 20);
    ctx.bezierCurveTo(-4, 23, -15, 17, -18, 10);
    ctx.closePath();
    ctx.fillStyle = 'rgba(' + col.glow + ',' + (0.86 * bright) + ')';
    ctx.fill();

    // Center Nexus Lance
    ctx.beginPath();
    ctx.moveTo(-34, 0);
    ctx.lineTo(-6, -9);
    ctx.lineTo(34, 0);
    ctx.lineTo(-6, 9);
    ctx.closePath();
    var lance = ctx.createLinearGradient(-34, 0, 34, 0);
    lance.addColorStop(0, 'rgba(221,214,254,' + (0.95 * bright) + ')');
    lance.addColorStop(0.5, 'rgba(' + col.glow + ',' + (0.95 * bright) + ')');
    lance.addColorStop(1, 'rgba(56,189,248,' + (0.95 * bright) + ')');
    ctx.fillStyle = lance;
    ctx.fill();

    ctx.restore();
  };

  window.EvoxaOrb = Orb;
  window.EvoxaAccents = ACCENTS;
})();
