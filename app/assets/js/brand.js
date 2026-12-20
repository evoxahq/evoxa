/* EVOXA 7.2 — Brand Identity System & Cinematic Startup Reveal
 *
 * Original Geometric Mark ("Kinetic Prism"):
 *   Three precision paths forming an abstract forward-evolving E / nexus spark:
 *   - Top Wing:    M20 40 C24 20 44 12 74 18 L65 30 C46 27 35 33 32 40 Z
 *   - Bottom Wing: M20 60 C24 80 44 88 74 82 L65 70 C46 73 35 67 32 60 Z
 *   - Nexus Lance: M16 50 L44 41 L84 50 L44 59 Z
 *
 * Variants: 'dark' | 'light' | 'mono'
 */
(function () {
  'use strict';

  var PATHS = {
    top: 'M20 40 C24 20 44 12 74 18 L65 30 C46 27 35 33 32 40 Z',
    bot: 'M20 60 C24 80 44 88 74 82 L65 70 C46 73 35 67 32 60 Z',
    mid: 'M16 50 L44 41 L84 50 L44 59 Z'
  };

  var PALETTE = [
    { name: 'Midnight', hex: '#050610' },
    { name: 'Deep Navy', hex: '#0E1024' },
    { name: 'Electric Violet', hex: '#8B5CF6' },
    { name: 'Cosmic Indigo', hex: '#6366F1' },
    { name: 'Hyper Blue', hex: '#38BDF8' }
  ];

  var uid = 0;

  function markSvg(opts) {
    opts = opts || {};
    var variant = opts.variant || 'dark';
    var size = opts.size || 28;
    var id = 'evb' + (++uid);

    if (variant === 'mono') {
      return '<svg class="ev-mark ev-mark-mono" width="' + size + '" height="' + size + '" viewBox="0 0 100 100" fill="none" aria-hidden="true">' +
        '<path d="' + PATHS.top + '" fill="currentColor"/>' +
        '<path d="' + PATHS.bot + '" fill="currentColor"/>' +
        '<path d="' + PATHS.mid + '" fill="currentColor"/>' +
      '</svg>';
    }

    var cTopA = variant === 'light' ? '#0284C7' : '#38BDF8';
    var cTopB = variant === 'light' ? '#4338CA' : '#6366F1';
    var cBotA = variant === 'light' ? '#5B21B6' : '#7C3AED';
    var cBotB = variant === 'light' ? '#7E22CE' : '#A855F7';
    var cMidA = variant === 'light' ? '#6D28D9' : '#C4B5FD';
    var cMidB = variant === 'light' ? '#4F46E5' : '#8B5CF6';
    var cMidC = variant === 'light' ? '#0284C7' : '#38BDF8';

    return '<svg class="ev-mark ev-mark-' + variant + '" width="' + size + '" height="' + size + '" viewBox="0 0 100 100" fill="none" aria-hidden="true">' +
      '<defs>' +
        '<linearGradient id="' + id + 't" x1="20" y1="16" x2="74" y2="40" gradientUnits="userSpaceOnUse">' +
          '<stop offset="0%" stop-color="' + cTopA + '"/>' +
          '<stop offset="100%" stop-color="' + cTopB + '"/>' +
        '</linearGradient>' +
        '<linearGradient id="' + id + 'b" x1="20" y1="84" x2="74" y2="60" gradientUnits="userSpaceOnUse">' +
          '<stop offset="0%" stop-color="' + cBotA + '"/>' +
          '<stop offset="100%" stop-color="' + cBotB + '"/>' +
        '</linearGradient>' +
        '<linearGradient id="' + id + 'm" x1="16" y1="50" x2="84" y2="50" gradientUnits="userSpaceOnUse">' +
          '<stop offset="0%" stop-color="' + cMidA + '"/>' +
          '<stop offset="48%" stop-color="' + cMidB + '"/>' +
          '<stop offset="100%" stop-color="' + cMidC + '"/>' +
        '</linearGradient>' +
      '</defs>' +
      '<path d="' + PATHS.top + '" fill="url(#' + id + 't)"/>' +
      '<path d="' + PATHS.bot + '" fill="url(#' + id + 'b)"/>' +
      '<path d="' + PATHS.mid + '" fill="url(#' + id + 'm)"/>' +
    '</svg>';
  }

  function wordmarkHtml(opts) {
    opts = opts || {};
    var variant = opts.variant || 'dark';
    return '<span class="ev-wordmark ev-wm-' + variant + '">EVOXA</span>';
  }

  function lockupHtml(opts) {
    opts = opts || {};
    var variant = opts.variant || 'dark';
    var size = opts.size || 28;
    return '<span class="ev-lockup ev-lockup-' + variant + '">' +
      markSvg({ variant: variant, size: size }) +
      wordmarkHtml({ variant: variant }) +
    '</span>';
  }

  // Plays the 6-stage cinematic startup reveal ONCE on boot.
  function playSplash(opts) {
    opts = opts || {};
    var root = opts.root;
    var canvas = opts.canvas;
    var bar = opts.bar;
    var onDone = opts.onDone || function () {};
    var reduced = !!opts.reducedMotion;
    if (!root) { onDone(); return function () {}; }

    var stopped = false;
    var raf = null;
    var timers = [];

    function finish() {
      if (stopped) return;
      stopped = true;
      if (raf) { cancelAnimationFrame(raf); raf = null; }
      timers.forEach(function (t) { clearTimeout(t); });
      if (bar) bar.style.width = '100%';
      onDone();
    }

    if (reduced) {
      root.classList.add('stage-intro', 'stage-construct', 'stage-shimmer', 'stage-wordmark');
      if (bar) bar.style.width = '100%';
      timers.push(setTimeout(finish, 360));
      return finish;
    }

    // Stage 1: Introduction
    root.classList.add('stage-intro');
    if (bar) bar.style.width = '18%';

    // Stage 2: Controlled converging particles on lightweight canvas
    if (canvas && canvas.getContext) {
      try {
        var ctx = canvas.getContext('2d');
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        var w = 220, h = 220;
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        var targets = [
          { x: 110, y: 66 },
          { x: 152, y: 110 },
          { x: 110, y: 154 },
          { x: 64, y: 110 }
        ];
        var parts = [];
        for (var i = 0; i < 18; i++) {
          var tgt = targets[i % targets.length];
          var ang = (Math.PI * 2 * i) / 18 + (i % 3) * 0.25;
          var dist = 76 + (i % 4) * 14;
          parts.push({
            sx: 110 + Math.cos(ang) * dist,
            sy: 110 + Math.sin(ang) * dist,
            tx: tgt.x,
            ty: tgt.y,
            r: 1.3 + (i % 3) * 0.55,
            c: i % 2 === 0 ? '56, 189, 248' : '167, 139, 250',
            delay: (i % 5) * 0.04
          });
        }

        var t0 = performance.now();
        var drawParticles = function (now) {
          if (stopped) return;
          var elapsed = (now - t0) / 1000;
          if (elapsed > 1.35) {
            ctx.clearRect(0, 0, w, h);
            return;
          }
          ctx.clearRect(0, 0, w, h);
          for (var j = 0; j < parts.length; j++) {
            var p = parts[j];
            var u = Math.max(0, Math.min(1, (elapsed - p.delay) / 0.88));
            if (u <= 0) continue;
            var ease = 1 - Math.pow(1 - u, 3);
            var px = p.sx + (p.tx - p.sx) * ease;
            var py = p.sy + (p.ty - p.sy) * ease;
            var alpha = u < 0.7 ? Math.min(0.9, u * 2.2) : Math.max(0, (1 - u) * 3);
            ctx.beginPath();
            ctx.arc(px, py, p.r, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(' + p.c + ',' + alpha.toFixed(3) + ')';
            ctx.fill();
          }
          raf = requestAnimationFrame(drawParticles);
        };
        raf = requestAnimationFrame(drawParticles);
      } catch (e) { }
    }

    // Stage 3: Logo construction (stroke draw -> gradient fill)
    timers.push(setTimeout(function () {
      if (stopped) return;
      root.classList.add('stage-construct');
      if (bar) bar.style.width = '54%';
    }, 520));

    // Stage 4: Signature illumination sweep
    timers.push(setTimeout(function () {
      if (stopped) return;
      root.classList.add('stage-shimmer');
      if (bar) bar.style.width = '78%';
    }, 1350));

    // Stage 5: Wordmark reveal
    timers.push(setTimeout(function () {
      if (stopped) return;
      root.classList.add('stage-wordmark');
      if (bar) bar.style.width = '94%';
    }, 1720));

    // Stage 6: Brief final presentation -> transition into app
    timers.push(setTimeout(finish, 2650));

    return finish;
  }

  window.EvoxaBrand = {
    PATHS: PATHS,
    PALETTE: PALETTE,
    mark: markSvg,
    wordmark: wordmarkHtml,
    lockup: lockupHtml,
    playSplash: playSplash
  };
})();
