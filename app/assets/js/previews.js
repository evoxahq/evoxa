/* Link previews for chat messages (3.8).
 *
 * Finished messages only (never during streaming): website links become
 * OpenGraph cards (title/description/thumbnail/host, fetched through the
 * native HTTP bridge and cached), image/GIF links become inline media
 * (GIFs animate continuously), direct video files become looping muted
 * players, YouTube links become thumbnail cards. Everything loads lazily
 * near the viewport, is capped per message, and is built with DOM
 * textContent so fetched metadata can never inject markup.
 */
(function () {
  'use strict';

  var B = window.EvoxaBridge;
  var MAX_PER_MSG = 3;
  var CACHE_KEY = 'evoxa.previews.v1';
  var cache = {};
  try {
    var raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') cache = parsed;
    }
  } catch (e) { }

  function persist() {
    try {
      var keys = Object.keys(cache);
      while (keys.length > 60) delete cache[keys.shift()];
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch (e) { }
  }

  function decodeEntities(s) {
    return String(s || '')
      .replace(/&#(\d+);/g, function (_, n) {
        try { return String.fromCharCode(Math.min(0x10FFFF, parseInt(n, 10) || 32)); } catch (e) { return ' '; }
      })
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ').trim();
  }

  function metaContent(html, key, useName) {
    var attr = useName ? 'name' : 'property';
    var m = new RegExp(attr + '=["\']' + key + '["\'][^>]*content=["\']([^"\']*)', 'i').exec(html)
      || new RegExp('content=["\']([^"\']*)["\'][^>]*' + attr + '=["\']' + key + '["\']', 'i').exec(html);
    return m ? decodeEntities(m[1]) : '';
  }

  function parsePage(html, baseUrl) {
    var title = metaContent(html, 'og:title') || metaContent(html, 'twitter:title');
    if (!title) {
      var tm = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
      if (tm) title = decodeEntities(tm[1]);
    }
    var desc = metaContent(html, 'og:description') || metaContent(html, 'twitter:description')
      || metaContent(html, 'description', true);
    var image = metaContent(html, 'og:image') || metaContent(html, 'twitter:image');
    if (image) {
      try { image = new URL(image, baseUrl).href; } catch (e) { image = ''; }
    }
    if (image && !/^https?:\/\//i.test(image)) image = '';
    return { title: title, desc: desc.slice(0, 220), image: image };
  }

  function classify(url) {
    var u;
    try { u = new URL(url); } catch (e) { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    var path = (u.pathname || '').toLowerCase();
    var host = u.hostname.toLowerCase();
    if (/\.(mp4|webm|mov|m4v)(\?|#|$)/.test(path) || /\.(mp4|webm|mov|m4v)(\?|#|$)/.test(url.toLowerCase())) {
      return { kind: 'video', url: url };
    }
    var yt = /(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/.exec(url);
    if (yt) return { kind: 'youtube', url: url, id: yt[1] };
    var isGifHost = /(^|\.)giphy\.com$/.test(host) || /(^|\.)tenor\.com$/.test(host);
    if (/\.(gif)(\?|#|$)/.test(path) || isGifHost) return { kind: 'gif', url: url };
    if (/\.(jpe?g|png|webp|avif|bmp|svg)(\?|#|$)/.test(path)) return { kind: 'image', url: url };
    return { kind: 'web', url: url, host: host };
  }

  function urlsInBubble(bubble) {
    var out = [];
    var seen = {};
    function push(u) {
      if (!u || seen[u]) return;
      seen[u] = true;
      out.push(u);
    }
    var anchors = bubble.querySelectorAll('a[data-url]');
    for (var i = 0; i < anchors.length; i++) push(anchors[i].getAttribute('data-url'));
    if (!out.length) {
      var text = bubble.textContent || '';
      var m;
      var re = /https?:\/\/[^\s<>"')\]]+/g;
      while ((m = re.exec(text)) !== null) {
        push(m[0].replace(/[.,;:!?]+$/, ''));
      }
    }
    return out.slice(0, MAX_PER_MSG);
  }

  // ---- lazy loading near the viewport ------------------------------------
  var io = null;
  try {
    if ('IntersectionObserver' in window) {
      io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            io.unobserve(en.target);
            loadSlot(en.target);
          }
        });
      }, { rootMargin: '600px 0px' });
    }
  } catch (e) { io = null; }

  function armSlot(slot) {
    if (io) io.observe(slot);
    else loadSlot(slot);
  }

  function anchorFor(url) {
    var a = document.createElement('a');
    a.className = 'link-card';
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener';
    return a;
  }

  function faviconEl(host) {
    var img = document.createElement('img');
    img.className = 'lc-fav';
    img.alt = '';
    img.loading = 'lazy';
    img.src = 'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(host) + '&sz=64';
    return img;
  }

  function fillWebCard(slot, data) {
    var url = slot.getAttribute('data-url');
    var host = '';
    try { host = new URL(url).hostname; } catch (e) { }
    slot.textContent = '';
    var a = anchorFor(url);
    if (data && data.image) {
      var img = document.createElement('img');
      img.className = 'lc-thumb';
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src = data.image;
      a.appendChild(img);
    }
    var body = document.createElement('div');
    body.className = 'lc-body';
    var title = document.createElement('div');
    title.className = 'lc-title';
    title.textContent = (data && data.title) || host || url;
    body.appendChild(title);
    if (data && data.desc) {
      var desc = document.createElement('div');
      desc.className = 'lc-desc';
      desc.textContent = data.desc;
      body.appendChild(desc);
    }
    var hostLine = document.createElement('div');
    hostLine.className = 'lc-host';
    if (host) hostLine.appendChild(faviconEl(host));
    var hostText = document.createElement('span');
    hostText.textContent = host;
    hostLine.appendChild(hostText);
    body.appendChild(hostLine);
    a.appendChild(body);
    slot.appendChild(a);
  }

  function viewerOpen(src, kind) {
    var viewer = document.getElementById('mediaViewer');
    if (!viewer) {
      viewer = document.createElement('div');
      viewer.id = 'mediaViewer';
      viewer.innerHTML = '<div class="mv-backdrop"></div>';
      document.body.appendChild(viewer);
      viewer.addEventListener('click', function () { viewerClose(viewer); });
    }
    viewer.textContent = '';
    var el;
    if (kind === 'video') {
      el = document.createElement('video');
      el.src = src; el.controls = true; el.autoplay = true; el.loop = true;
    } else {
      el = document.createElement('img');
      el.src = src; el.alt = '';
    }
    viewer.appendChild(el);
    viewer.classList.add('show');
  }

  function viewerClose(viewer) {
    viewer.classList.remove('show');
    viewer.textContent = '';
  }

  function loadSlot(slot) {
    var url = slot.getAttribute('data-url');
    var kind = slot.getAttribute('data-kind');
    if (!url || slot.getAttribute('data-loaded') === '1') return;
    slot.setAttribute('data-loaded', '1');
    if (kind === 'image' || kind === 'gif') {
      var wrap = document.createElement('button');
      wrap.type = 'button';
      wrap.className = 'link-media-wrap';
      var img = document.createElement('img');
      img.className = 'link-media';
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src = url;
      wrap.appendChild(img);
      if (kind === 'gif') {
        var badge = document.createElement('span');
        badge.className = 'gif-badge';
        badge.textContent = 'GIF';
        wrap.appendChild(badge);
      }
      wrap.addEventListener('click', function (e) {
        e.preventDefault();
        viewerOpen(url, 'image');
      });
      slot.appendChild(wrap);
      return;
    }
    if (kind === 'video') {
      var vwrap = document.createElement('button');
      vwrap.type = 'button';
      vwrap.className = 'link-media-wrap';
      var video = document.createElement('video');
      video.className = 'link-media';
      video.src = url;
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.autoplay = true;
      video.preload = 'metadata';
      vwrap.appendChild(video);
      var vbadge = document.createElement('span');
      vbadge.className = 'gif-badge';
      vbadge.textContent = 'VIDEO';
      vwrap.appendChild(vbadge);
      vwrap.addEventListener('click', function (e) {
        e.preventDefault();
        viewerOpen(url, 'video');
      });
      slot.appendChild(vwrap);
      return;
    }
    if (kind === 'youtube') {
      var id = slot.getAttribute('data-yt') || '';
      var ya = anchorFor(url);
      ya.className = 'link-card link-video-card';
      var thumb = document.createElement('img');
      thumb.className = 'lc-thumb link-media';
      thumb.alt = '';
      thumb.loading = 'lazy';
      thumb.decoding = 'async';
      thumb.src = 'https://i.ytimg.com/vi/' + encodeURIComponent(id) + '/hqdefault.jpg';
      ya.appendChild(thumb);
      var play = document.createElement('span');
      play.className = 'play-badge';
      play.textContent = '▶';
      ya.appendChild(play);
      slot.appendChild(ya);
      return;
    }
    // Website: cached OpenGraph card, or fetch once thru the native bridge.
    if (cache[url]) { fillWebCard(slot, cache[url]); return; }
    fillWebCard(slot, null);
    if (!B || !B.http) return;
    B.http({
      url: url,
      headers: { 'User-Agent': 'Mozilla/5.0 (Android) EvoxaLinkPreview' }
    }).then(function (res) {
      if (!res || res.status < 200 || res.status >= 400 || !res.body) return;
      var data = parsePage(String(res.body), url);
      cache[url] = data;
      persist();
      if (slot.isConnected) fillWebCard(slot, data);
    }).catch(function () { /* placeholder card stays */ });
  }

  function enhance(bubble) {
    if (!bubble || bubble.querySelector('.link-previews')) return;
    var urls = urlsInBubble(bubble);
    if (!urls.length) return;
    var box = document.createElement('div');
    box.className = 'link-previews';
    var added = 0;
    urls.forEach(function (url) {
      var c = classify(url);
      if (!c) return;
      var slot = document.createElement('div');
      slot.className = 'link-slot';
      slot.setAttribute('data-url', c.url);
      slot.setAttribute('data-kind', c.kind);
      if (c.id) slot.setAttribute('data-yt', c.id);
      box.appendChild(slot);
      armSlot(slot);
      added++;
    });
    if (added) bubble.appendChild(box);
  }

  window.EvoxaPreviews = { enhance: enhance, classify: classify };
})();
