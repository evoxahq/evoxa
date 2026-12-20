/* WhatsApp assistant: natural-language intent parsing, contact resolution,
   scheduling and reliable delivery. Runs entirely on-device; contacts never
   leave the phone. */
(function () {
  'use strict';

  var B = window.EvoxaBridge;
  var WA_RE = /(whats\s?app|watsapp|whatsap|\bwa\b)/i;
  var MONTHS = {
    jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
    may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7,
    sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10,
    dec: 11, december: 11
  };
  var WEEKDAYS = {
    sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2,
    wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4,
    friday: 5, fri: 5, saturday: 6, sat: 6
  };
  var NUMBER_WORDS = {
    a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
    seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
    fifteen: 15, twenty: 20, thirty: 30, forty: 40, fortyfive: 45,
    sixty: 60, ninety: 90, half: 0.5
  };
  var RELATION_VARIANTS = {
    mom: ['maa', 'mummy', 'mother', 'mommy', 'mum'],
    mommy: ['mom', 'maa', 'mother', 'mum'],
    mother: ['mom', 'maa', 'mummy', 'mum'],
    mum: ['mom', 'maa', 'mummy', 'mother'],
    mummy: ['mom', 'maa', 'mother', 'mum'],
    maa: ['mom', 'mummy', 'mother', 'mum'],
    dad: ['papa', 'father', 'daddy', 'pappa'],
    daddy: ['dad', 'papa', 'father'],
    father: ['dad', 'papa', 'daddy'],
    papa: ['dad', 'father', 'daddy'],
    bhai: ['brother', 'bro', 'bhaiya'],
    brother: ['bhai', 'bro', 'bhaiya'],
    bro: ['bhai', 'brother', 'bhaiya'],
    bhaiya: ['bhai', 'brother', 'bro'],
    sister: ['didi', 'sis', 'behen'],
    didi: ['sister', 'sis', 'behen'],
    sis: ['sister', 'didi', 'behen'],
    wife: ['biwi', 'spouse'],
    husband: ['pati', 'spouse']
  };

  var ui = null;
  var pending = null;
  var lastPermission = null;
  var lastToolResult = null;

  function configure(api) { ui = api; }

  function settings() {
    try { return ui && ui.getSettings ? ui.getSettings() : {}; } catch (e) { return {}; }
  }

  function aliasMap() {
    var s = settings();
    if (!s.waAliases || typeof s.waAliases !== 'object') s.waAliases = {};
    return s.waAliases;
  }

  function saveAll() { try { if (ui && ui.save) ui.save(); } catch (e) { } }
  function toast(msg, err) { try { if (ui && ui.toast) ui.toast(msg, err); } catch (e) { } }
  function speak(msg) { try { if (ui && ui.speak) ui.speak(msg); } catch (e) { } }
  function addBot(msg) { try { if (ui && ui.addBot) ui.addBot(msg); } catch (e) { } }
  function chooser(title, options, cb) {
    try { if (ui && ui.chooser) ui.chooser(title, options, cb); } catch (e) { }
  }
  function refreshUI() { try { if (ui && ui.refresh) ui.refresh(); } catch (e) { } }

  // ------------------------------------------------------------- text tools

  function stripCommand(text) {
    return String(text || '')
      .replace(/^\s*(hey|ok|okay|yo)\s+/i, '')
      .replace(/^\s*evoxa[\s,:\-]*/i, '')
      .replace(/^\s*(please|can you|could you|would you|will you)\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normKey(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/^(my|our|the)\s+/, '')
      .replace(/[’']s\b/g, '')
      .replace(/[^a-z0-9\u0900-\u097F ]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function digitsOf(s) {
    var d = String(s || '').replace(/[^\d]/g, '');
    return d;
  }

  function looksLikeNumber(s) {
    var d = digitsOf(s);
    return d.length >= 7 && d.length <= 15 && /^[\s+()\-.\d]+$/.test(String(s || ''));
  }

  function cleanRecipient(s) {
    return String(s || '')
      .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, '')
      .replace(/^(?:a|an|the|to|for)\s+/i, '')
      .replace(/\b(?:on|via|through|using|over)\s+(?:whats\s?app|wa)\b/ig, ' ')
      .replace(/\bwhats\s?app\b/ig, ' ')
      .replace(/\s+(?:ko|par|pe|se|ke\s+liye)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function cleanMessage(s) {
    return String(s || '')
      .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, '')
      .replace(/^(?:saying|say|that|ki|:|-)\s+/i, '')
      .replace(/\s+(?:message|msg|text)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isWhatsApp(text) {
    return WA_RE.test(String(text || ''));
  }

  // -------------------------------------------------------------- time parse

  function quoteRanges(text) {
    var ranges = [];
    var re = /["“'‘][^"”'’]*["”'’]/g, m;
    while ((m = re.exec(text))) ranges.push([m.index, m.index + m[0].length]);
    return ranges;
  }

  function inRanges(idx, ranges) {
    for (var i = 0; i < ranges.length; i++) {
      if (idx >= ranges[i][0] && idx < ranges[i][1]) return true;
    }
    return false;
  }

  function numberFrom(s) {
    var t = String(s || '').toLowerCase().replace(/[-\s]/g, '');
    if (NUMBER_WORDS[t] != null) return NUMBER_WORDS[t];
    var n = parseFloat(t);
    return isNaN(n) ? null : n;
  }

  function durationMs(value, unit) {
    var n = numberFrom(value);
    if (n == null) return null;
    var u = String(unit || '').toLowerCase();
    if (/^s/.test(u)) return n * 1000;
    if (/^m/.test(u)) return n * 60000;
    if (/^h/.test(u)) return n * 3600000;
    if (/^d/.test(u)) return n * 86400000;
    if (/^w/.test(u)) return n * 7 * 86400000;
    return null;
  }

  function atClock(base, hour, minute, ap) {
    var h = hour | 0, m = minute == null ? 0 : minute | 0;
    if (ap) {
      ap = ap.replace(/\./g, '').toLowerCase();
      if (ap === 'pm' && h < 12) h += 12;
      if (ap === 'am' && h === 12) h = 0;
    }
    if (h > 23 || m > 59) return null;
    var d = new Date(base.getTime());
    d.setHours(h, m, 0, 0);
    return d;
  }

  function extractWhen(text) {
    var t = String(text || '');
    var ranges = quoteRanges(t);
    var now = new Date();
    var candidates = [];

    // ---- durations: "in 10 minutes", "after 2 hours", "10 min baad"
    var durRe = /\b(?:in|after|within)\s+(an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fortyfive|sixty|ninety|\d+(?:\.\d+)?)\s*(seconds?|secs?|sec|minutes?|mins?|min|hours?|hrs?|hr|days?|weeks?)\b/gi;
    var dm;
    while ((dm = durRe.exec(t))) {
      if (inRanges(dm.index, ranges)) continue;
      var ms = durationMs(dm[1], dm[2]);
      if (ms != null) candidates.push({ start: dm.index, end: dm.index + dm[0].length, at: now.getTime() + ms, kind: 'duration' });
    }
    var durRe2 = /\b(an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fortyfive|sixty|ninety|\d+(?:\.\d+)?)\s*(seconds?|secs?|sec|minutes?|mins?|min|hours?|hrs?|hr|days?|weeks?)\s*(?:from\s+now|later|baad|mein|me)\b/gi;
    while ((dm = durRe2.exec(t))) {
      if (inRanges(dm.index, ranges)) continue;
      var ms2 = durationMs(dm[1], dm[2]);
      if (ms2 != null) candidates.push({ start: dm.index, end: dm.index + dm[0].length, at: now.getTime() + ms2, kind: 'duration' });
    }
    var halfRe = /\b(?:in|after)\s+half\s+an?\s+hour\b/i;
    if ((dm = halfRe.exec(t)) && !inRanges(dm.index, ranges)) {
      candidates.push({ start: dm.index, end: dm.index + dm[0].length, at: now.getTime() + 1800000, kind: 'duration' });
    }
    var hrRe = /\b(?:in|after)\s+an?\s+hour\b/i;
    if ((dm = hrRe.exec(t)) && !inRanges(dm.index, ranges)) {
      candidates.push({ start: dm.index, end: dm.index + dm[0].length, at: now.getTime() + 3600000, kind: 'duration' });
    }

    // ---- clock times
    var clock = null;
    var clockSpans = [];
    var clockRe = /\b(?:at|by|around|@)\s*(\d{1,2})(?::(\d{1,2}))?\s*(a\.?m\.?|p\.?m\.?)?\b/gi;
    while ((dm = clockRe.exec(t))) {
      if (inRanges(dm.index, ranges)) continue;
      var c1 = { h: parseInt(dm[1], 10), m: dm[2] ? parseInt(dm[2], 10) : 0, ap: dm[3] || '' };
      if (c1.h <= 23 && c1.m <= 59) { clock = c1; clockSpans.push([dm.index, dm.index + dm[0].length]); }
    }
    var clockRe2 = /\b(\d{1,2}):(\d{2})\s*(a\.?m\.?|p\.?m\.?)?\b/gi;
    while ((dm = clockRe2.exec(t))) {
      if (inRanges(dm.index, ranges)) continue;
      var c2 = { h: parseInt(dm[1], 10), m: parseInt(dm[2], 10), ap: dm[3] || '' };
      if (c2.h <= 23 && c2.m <= 59) { clock = c2; clockSpans.push([dm.index, dm.index + dm[0].length]); }
    }
    var clockRe3 = /\b(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)\b/gi;
    while ((dm = clockRe3.exec(t))) {
      if (inRanges(dm.index, ranges)) continue;
      var c3 = { h: parseInt(dm[1], 10), m: 0, ap: dm[2] || '' };
      if (c3.h <= 23) { clock = c3; clockSpans.push([dm.index, dm.index + dm[0].length]); }
    }
    var bajeRe = /\b(?:subah|shaam|sham|dopahar|raat)?\s*(\d{1,2})\s*baje\b/gi;
    while ((dm = bajeRe.exec(t))) {
      if (inRanges(dm.index, ranges)) continue;
      var prefix = String(dm[0]).toLowerCase();
      var ap = /shaam|sham|raat|dopahar/.test(prefix) ? 'pm' : /subah/.test(prefix) ? 'am' : '';
      var c4 = { h: parseInt(dm[1], 10), m: 0, ap: ap };
      if (c4.h <= 23) { clock = c4; clockSpans.push([dm.index, dm.index + dm[0].length]); }
    }
    if (/\bnoon\b/i.test(t) && !inRanges(t.toLowerCase().indexOf('noon'), ranges)) {
      clock = { h: 12, m: 0, ap: '' };
    }
    if (/\bmidnight\b/i.test(t)) clock = { h: 0, m: 0, ap: '' };

    // ---- date and day expressions
    var datePart = null;
    var dateSpans = [];
    var dayRe = /\b(day\s+after\s+tomorrow|tomorrow|today|tonight|this\s+morning|this\s+afternoon|this\s+evening|tomorrow\s+(?:morning|afternoon|evening|night)|next\s+week)\b/gi;
    while ((dm = dayRe.exec(t))) {
      if (inRanges(dm.index, ranges)) continue;
      var word = dm[0].toLowerCase().replace(/\s+/g, ' ');
      var d0 = new Date(now.getTime());
      var period = '';
      if (/day after tomorrow/.test(word)) d0.setDate(d0.getDate() + 2);
      else if (/tomorrow/.test(word)) d0.setDate(d0.getDate() + 1);
      else if (/next week/.test(word)) d0.setDate(d0.getDate() + 7);
      if (/morning/.test(word)) period = 'morning';
      if (/afternoon/.test(word)) period = 'afternoon';
      if (/evening|tonight/.test(word)) period = 'evening';
      if (/night/.test(word)) period = 'night';
      datePart = { date: d0, explicitDay: true, period: period };
      dateSpans.push([dm.index, dm.index + dm[0].length]);
    }
    var weekdayRe = /\b(?:(next|this|coming|on)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)\b/gi;
    while ((dm = weekdayRe.exec(t))) {
      if (inRanges(dm.index, ranges)) continue;
      var wd = WEEKDAYS[dm[2].toLowerCase()];
      if (wd == null) continue;
      var d1 = new Date(now.getTime());
      var diff = (wd - d1.getDay() + 7) % 7;
      if (diff === 0) diff = 7;
      d1.setDate(d1.getDate() + diff);
      datePart = { date: d1, explicitDay: true, period: '' };
      dateSpans.push([dm.index, dm.index + dm[0].length]);
    }
    var monthRe = /\b(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{2,4}))?\b/gi;
    while ((dm = monthRe.exec(t))) {
      if (inRanges(dm.index, ranges)) continue;
      var mon = MONTHS[dm[2].toLowerCase()];
      var day = parseInt(dm[1], 10);
      var yr = dm[3] ? parseInt(dm[3], 10) : now.getFullYear();
      if (yr < 100) yr += 2000;
      if (mon == null || day < 1 || day > 31) continue;
      var d2 = new Date(yr, mon, day, 9, 0, 0, 0);
      if (!dm[3] && d2.getTime() < now.getTime() - 3600000) d2.setFullYear(yr + 1);
      datePart = { date: d2, explicitDay: true, period: '' };
      dateSpans.push([dm.index, dm.index + dm[0].length]);
    }
    var monthRe2 = /\b(?:on\s+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{2,4}))?\b/gi;
    while ((dm = monthRe2.exec(t))) {
      if (inRanges(dm.index, ranges)) continue;
      var mon2 = MONTHS[dm[1].toLowerCase()];
      var day2 = parseInt(dm[2], 10);
      var yr2 = dm[3] ? parseInt(dm[3], 10) : now.getFullYear();
      if (yr2 < 100) yr2 += 2000;
      if (mon2 == null || day2 < 1 || day2 > 31) continue;
      var d3 = new Date(yr2, mon2, day2, 9, 0, 0, 0);
      if (!dm[3] && d3.getTime() < now.getTime() - 3600000) d3.setFullYear(yr2 + 1);
      datePart = { date: d3, explicitDay: true, period: '' };
      dateSpans.push([dm.index, dm.index + dm[0].length]);
    }
    var isoRe = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g;
    while ((dm = isoRe.exec(t))) {
      if (inRanges(dm.index, ranges)) continue;
      var d4 = new Date(parseInt(dm[1], 10), parseInt(dm[2], 10) - 1, parseInt(dm[3], 10), 9, 0, 0, 0);
      if (!isNaN(d4.getTime())) { datePart = { date: d4, explicitDay: true, period: '' }; dateSpans.push([dm.index, dm.index + dm[0].length]); }
    }
    var slashRe = /\b(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?\b/g;
    while ((dm = slashRe.exec(t))) {
      if (inRanges(dm.index, ranges)) continue;
      var a = parseInt(dm[1], 10), b = parseInt(dm[2], 10);
      var dayS = a, monS = b - 1;
      if (a > 12 && b <= 12) { dayS = a; monS = b - 1; }
      else if (b > 12 && a <= 12) { dayS = b; monS = a - 1; }
      var yrS = dm[3] ? parseInt(dm[3], 10) : now.getFullYear();
      if (yrS < 100) yrS += 2000;
      if (monS < 0 || monS > 11 || dayS < 1 || dayS > 31) continue;
      var d5 = new Date(yrS, monS, dayS, 9, 0, 0, 0);
      if (!dm[3] && d5.getTime() < now.getTime() - 3600000) d5.setFullYear(yrS + 1);
      datePart = { date: d5, explicitDay: true, period: '' };
      dateSpans.push([dm.index, dm.index + dm[0].length]);
    }

    if (datePart) {
      candidates.push({ start: dateSpans[0][0], end: dateSpans[0][1], datePart: datePart, kind: 'date', spans: dateSpans.slice() });
    }
    if (clock) {
      candidates.push({ start: clockSpans[0][0], end: clockSpans[0][1], clock: clock, kind: 'clock', spans: clockSpans.slice() });
    }

    if (!candidates.length) return null;

    // A duration always wins: "in 10 minutes" may also contain no other date.
    var duration = null, dateC = null, clockC = null;
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (c.kind === 'duration') duration = c;
      if (c.kind === 'date') dateC = c;
      if (c.kind === 'clock') clockC = c;
    }

    var at;
    var spans = [];
    var explicitDate = false;
    if (duration) {
      at = duration.at;
      spans.push([duration.start, duration.end]);
      explicitDate = true;
    } else {
      var base = new Date(now.getTime());
      var dateInfo = dateC ? dateC.datePart : null;
      if (dateInfo) {
        base = new Date(dateInfo.date.getTime());
        explicitDate = true;
        spans = spans.concat(dateC.spans);
      }
      var clockInfo = clockC ? clockC.clock : null;
      if (clockInfo) {
        spans = spans.concat(clockC.spans);
        var ap = clockInfo.ap;
        if (!ap && dateInfo && dateInfo.period === 'evening' && clockInfo.h <= 11) ap = 'pm';
        if (!ap && dateInfo && dateInfo.period === 'morning' && clockInfo.h <= 11) ap = 'am';
        base = atClock(base, clockInfo.h, clockInfo.m, ap);
        if (!base) return null;
        if (!ap && !dateInfo && clockInfo.h >= 1 && clockInfo.h <= 11) {
          // No am/pm: choose the nearest future occurrence of this hour.
          var am = atClock(now, clockInfo.h, clockInfo.m, 'am');
          var pm = atClock(now, clockInfo.h, clockInfo.m, 'pm');
          var choices = [am, pm].filter(function (x) { return x && x.getTime() > now.getTime(); });
          choices.sort(function (x, y) { return x - y; });
          base = choices.length ? choices[0] : pm;
        }
        if (!dateInfo && base.getTime() <= now.getTime() + 2000) base.setDate(base.getDate() + 1);
      } else if (dateInfo) {
        if (dateInfo.period === 'morning') base.setHours(9, 0, 0, 0);
        else if (dateInfo.period === 'afternoon') base.setHours(15, 0, 0, 0);
        else if (dateInfo.period === 'evening') base.setHours(19, 0, 0, 0);
        else if (dateInfo.period === 'night') base.setHours(21, 0, 0, 0);
        else base.setHours(9, 0, 0, 0);
      }
      if (base.getTime() <= now.getTime() + 2000) {
        if (dateInfo && !clockInfo) {
          if (dateInfo.explicitDay) {
            // "today" without a time already passed; use tomorrow 9 am.
            base.setDate(base.getDate() + 1);
          } else {
            base.setFullYear(base.getFullYear() + 1);
          }
        } else if (dateInfo && clockInfo) {
          base.setDate(base.getDate() + 1);
        }
      }
      at = base.getTime();
    }

    if (!at || at < now.getTime() + 3000) return null;

    // Include connector words ("on", "at", "by", "around") in the removal span.
    spans.sort(function (a, b) { return a[0] - b[0]; });
    var first = spans[0][0], last = spans[spans.length - 1][1];
    for (var k = 0; k < spans.length; k++) {
      var before = t.slice(Math.max(0, spans[k][0] - 6), spans[k][0]);
      var mm = /\b(on|at|by|around)\s*$/i.exec(before);
      if (mm) spans[k][0] -= mm[0].length;
    }
    first = Math.min.apply(null, spans.map(function (s) { return s[0]; }));
    last = Math.max.apply(null, spans.map(function (s) { return s[1]; }));

    return { at: at, label: formatWhen(at), start: first, end: last, explicitDate: explicitDate };
  }

  function formatWhen(at) {
    var d = new Date(at);
    var now = new Date();
    var time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    var startOf = function (x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
    var days = Math.round((startOf(d) - startOf(now)) / 86400000);
    if (days === 0) return 'today at ' + time;
    if (days === 1) return 'tomorrow at ' + time;
    if (days > 1 && days < 7) return 'on ' + d.toLocaleDateString([], { weekday: 'long' }) + ' at ' + time;
    return 'on ' + d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' at ' + time;
  }

  // ---------------------------------------------------------------- parsing

  function parse(text) {
    var raw = String(text || '').trim();
    if (!raw) return null;
    if (!isWhatsApp(raw)) return null;
    // Never hijack in-app UI navigation, search-bar taps, or Computer Use workflows as a recipient name!
    if (/\b(?:computer\s+use|search\s*(?:bar|icon|box|field)|(?:tap|click|press|focus)\s+(?:on\s+)?(?:the\s+)?|scroll\s+(?:up|down))\b/i.test(raw)
        || (/^(?:open\s+(?:whats\s?app|wa)\s+(?:and|then)\s+)?(?:search|find|look\s+up)\s+(?:for\s+)?/i.test(raw) && !/\b(?:send|bhej|schedule)\b/i.test(raw))) {
      return null;
    }

    var t = stripCommand(raw);

    if (/^(?:show|list|what|which|any)\b[\s\S]*\b(?:scheduled|pending|queued)\b[\s\S]*\b(?:whats\s?app|wa|messages?)\b/i.test(t)
        || /^(?:whats\s?app|wa)\s+(?:scheduled|queue|pending)\b/i.test(t)) {
      return { kind: 'list' };
    }
    if (/^(?:cancel|delete|remove|stop|clear)\b/i.test(t) && /(whats\s?app|\bwa\b|message|schedul)/i.test(t)) {
      var cm = /^(?:cancel|delete|remove|stop|clear)\s+(?:the\s+|all\s+)?(?:scheduled\s+|pending\s+)?(?:whats\s?app|wa)?\s*(?:messages?|message|sends?)?\s*(?:to\s+(.+)|for\s+(.+))?$/i.exec(t);
      return { kind: 'cancel', name: cm ? cleanRecipient(cm[1] || cm[2] || '') : '' };
    }
    var sm = /^(?:save|remember|store)\s+(.+?)(?:'s|s')?\s+(?:whats\s?app\s+)?(?:number|contact)\s+(?:as\s+)?([+\d][\d\s()\-.]{5,})$/i.exec(t);
    if (sm) return { kind: 'save', name: cleanRecipient(sm[1]), number: sm[2].trim() };

    var when = extractWhen(t);
    if (when) t = (t.slice(0, when.start) + ' ' + t.slice(when.end)).replace(/\s+/g, ' ').trim();

    // Remove the platform name and the "open WhatsApp and" prefix.
    t = t
      .replace(/^(?:open|launch|start)\s+(?:whats\s?app|wa)\s*(?:and|then)?\s*/i, '')
      .replace(/\b(?:on|via|through|using|over)\s+(?:whats\s?app|wa)\b/ig, ' ')
      .replace(/\b(?:whats\s?app|wa)\s+(?:par|pe|se)\b/ig, ' ')
      .replace(/\bwhats\s?app\b/ig, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!t) return null;

    var m;
    var recip = '', msg = '';

    // Hindi/Hinglish: "Maa ko Hii message bhej do"
    if ((m = /^(.+?)\s+ko\s+(.+?)\s+(?:message\s+|msg\s+|text\s+)?(?:bhej|send|kar|karo|kardo|de|dena|karna)\b(?:\s+(?:do|dena|karo|please))*\s*$/i.exec(t))) {
      recip = m[1]; msg = m[2];
    } else if ((m = /^(.+?)\s+ko\s+(?:bolo|bol\s+do|keh\s+do|keho|bata\s+do|batana|kehti)\s+(?:ki|that)?\s*(.+)$/i.exec(t))) {
      recip = m[1]; msg = m[2];
    } else if ((m = /^(.+?)\s+(?:message\s+|msg\s+|text\s+)?(?:bhej|send)\s*(?:do|dena|karo)?\s+(.+?)\s+ko\s*$/i.exec(t))) {
      msg = m[1]; recip = m[2];
    } else if ((m = /^(?:send|post|deliver|drop)\s+(?:a\s+|an\s+)?(?:message|msg|text)\s+(?:to|for)\s+(.+?)\s+(?:saying|that|with|containing|:|-)\s*(.+)$/i.exec(t))) {
      recip = m[1]; msg = m[2];
    } else if ((m = /^(?:send|post|deliver|drop)\s+(?:a\s+|an\s+)?(?:message|msg|text)\s+(?:to|for)\s+(.+?)\s*$/i.exec(t))) {
      recip = m[1]; msg = '';
    } else if ((m = /^(?:send|post|deliver|drop)\s+(.+?)\s+(?:message|msg|text)\s+(?:to|for)\s+(.+?)\s*$/i.exec(t))) {
      msg = m[1]; recip = m[2];
    } else if ((m = /^(?:send|post|deliver|drop)\s+(.+?)\s+(?:a\s+)?(?:message|msg|text)\s+(?:saying|that|:|-)\s*(.+)$/i.exec(t))) {
      recip = m[1]; msg = m[2];
    } else if ((m = /^(?:send|post|deliver|drop)\s+["“']?(.+?)["”']?\s+(?:to|for)\s+(.+?)\s*$/i.exec(t))) {
      msg = m[1]; recip = m[2];
    } else if ((m = /^(.+?)\s+(?:saying|to\s+say|that|ki|bolna|kehna)\s+(.+)$/i.exec(t))) {
      recip = m[1]; msg = m[2];
    } else if ((m = /^(?:message|msg|text|whatsapp|ping|tell|inform)\s+(.+?)\s+(?:saying|that|:|-)\s*(.+)$/i.exec(t))) {
      recip = m[1]; msg = m[2];
    } else if ((m = /^(?:message|msg|text|whatsapp|ping)\s+(.+?)\s*[,:-]\s*(.+)$/i.exec(t))) {
      recip = m[1]; msg = m[2];
    } else if ((m = /^(?:tell|inform)\s+(.+?)\s+(.+)$/i.exec(t))) {
      recip = m[1]; msg = m[2];
    } else if ((m = /^(?:message|msg|text|whatsapp|ping)\s+(\S+(?:\s+[A-Z][\w.'-]*)?)\s+(.+)$/i.exec(t))) {
      recip = m[1]; msg = m[2];
    } else if ((m = /^(.+?)\s+(?:message\s+)?(?:bhej|send)\s*(?:do|dena)?\s*(?:to\s+)?(.+)$/i.exec(t))) {
      // "Hii bhej do Maa ko" (recipient at the end, without "ko")
      msg = m[1]; recip = m[2];
    }

    recip = cleanRecipient(recip);
    msg = cleanMessage(msg);
    if (!recip && t) {
      // "WhatsApp Maa" — recipient only; Evoxa will ask for the message next.
      var words = t.split(/\s+/);
      if (words.length <= 6 && !/^(?:what|why|how|when|where|who|is|are|can|could|should|do|does)\b/i.test(t)) {
        recip = t;
      }
    }
    if (!recip) return { kind: 'invalid', raw: raw };
    if (looksLikeNumber(recip)) recip = recip.replace(/[^\d+]/g, '');
    return { kind: 'send', recipient: recip, message: msg, when: when, raw: raw };
  }

  // ------------------------------------------------------------- resolution

  function nameVariants(key) {
    var out = [];
    var parts = key.split(' ');
    var last = parts[parts.length - 1];
    if (RELATION_VARIANTS[key]) out = out.concat(RELATION_VARIANTS[key]);
    if (RELATION_VARIANTS[last]) out = out.concat(RELATION_VARIANTS[last]);
    // Also try the name without a relationship suffix ("maa ji" -> "maa").
    parts.forEach(function (p) {
      if (RELATION_VARIANTS[p]) out = out.concat(RELATION_VARIANTS[p]);
    });
    return out.filter(function (v, i) { return v && v !== key && out.indexOf(v) === i; });
  }

  function scoreContact(c, key) {
    var n = normKey(c.name);
    var d = String(c.digits || digitsOf(c.number));
    if (d && d === digitsOf(key)) return 100;
    if (n === key) return 90;
    if (n.split(' ').indexOf(key) >= 0) return 80;
    if (n.indexOf(key) === 0) return 70;
    if (n.indexOf(key) >= 0) return 55;
    return 10;
  }

  function dedupe(list) {
    var seen = {}, out = [];
    (list || []).forEach(function (c) {
      var d = String(c.digits || digitsOf(c.number));
      var k = d + '|' + normKey(c.name);
      if (!d || seen[k]) return;
      seen[k] = 1;
      out.push(c);
    });
    return out;
  }

  function fetchContacts(query) {
    try {
      var res = B.whatsappContacts ? B.whatsappContacts(query) : null;
      if (!res) return { ok: false, error: 'native' };
      if (res.ok === false) return { ok: false, error: res.error || 'lookup' };
      return { ok: true, contacts: dedupe(res.contacts || []) };
    } catch (e) {
      return { ok: false, error: 'lookup' };
    }
  }

  function lookup(name) {
    var raw = String(name || '').trim();
    var key = normKey(raw);
    if (looksLikeNumber(raw)) {
      return { ok: true, contact: { name: raw, number: raw.replace(/[^\d+]/g, ''), digits: digitsOf(raw), label: 'number' } };
    }
    var aliases = aliasMap();
    if (aliases[key]) {
      var a = aliases[key];
      return { ok: true, contact: { name: a.name || raw, number: a.number, digits: digitsOf(a.number), label: 'saved' } };
    }
    if (aliases[raw.toLowerCase()]) {
      var a2 = aliases[raw.toLowerCase()];
      return { ok: true, contact: { name: a2.name || raw, number: a2.number, digits: digitsOf(a2.number), label: 'saved' } };
    }

    var found = fetchContacts(raw);
    if (!found.ok) return found;
    var list = found.contacts || [];

    if (!list.length) {
      var variants = nameVariants(key);
      for (var i = 0; i < variants.length && !list.length; i++) {
        var r = fetchContacts(variants[i]);
        if (!r.ok && r.error === 'permission') return r;
        if (r.ok) list = list.concat(r.contacts || []);
      }
      list = dedupe(list);
    }

    if (!list.length) return { ok: false, error: 'not-found', query: raw };
    list.sort(function (a, b) { return scoreContact(b, key) - scoreContact(a, key); });

    var uniqueDigits = {};
    list.forEach(function (c) { uniqueDigits[String(c.digits || digitsOf(c.number))] = 1; });
    var digitKeys = Object.keys(uniqueDigits);
    if (digitKeys.length === 1) return { ok: true, contact: list[0] };
    return { ok: false, error: 'ambiguous', query: raw, matches: list.slice(0, 12) };
  }

  function rememberAlias(spoken, contact) {
    var key = normKey(spoken);
    if (!key || looksLikeNumber(spoken) || !contact || !contact.number) return;
    var d = digitsOf(contact.number);
    if (d.length < 7) return;
    var aliases = aliasMap();
    aliases[key] = { name: contact.name || spoken, number: contact.number, digits: d, at: Date.now() };
    try {
      var keys = Object.keys(aliases);
      if (keys.length > 80) keys.slice(0, keys.length - 80).forEach(function (k) { delete aliases[k]; });
    } catch (e) { }
    saveAll();
  }

  function saveExplicitAlias(name, number) {
    var key = normKey(name);
    if (!key || !number) return false;
    var aliases = aliasMap();
    aliases[key] = { name: name, number: number, digits: digitsOf(number), at: Date.now() };
    saveAll();
    refreshUI();
    return true;
  }

  // --------------------------------------------------------------- delivery

  function autoSendEnabled() {
    var s = settings();
    return s.waAutoSend !== false;
  }

  // When the user asked to auto-send but Accessibility is off, offer to turn
  // it on instead of silently leaving the message sitting in the chat.
  var a11yOffered = false;
  function offerAutoSend(res) {
    if (!res || res.scheduled || res.mode === 'auto' || !res.needsAccessibility) return;
    if (a11yOffered) return;
    a11yOffered = true;
    try {
      if (!ui || !ui.chooser) return;
      setTimeout(function () {
        ui.chooser('Auto-send is off. Turn Evoxa on in Accessibility and I will tap Send for you.', [
          { label: 'Enable auto-send', sub: 'Open Accessibility settings', value: 'open' },
          { label: 'I will tap Send', sub: 'Keep the chat open', value: 'later' }
        ], function (choice) {
          if (choice === 'open') {
            try { if (B.whatsappOpenA11y) B.whatsappOpenA11y(); } catch (e) { }
          }
        });
      }, 900);
    } catch (e) { }
  }

  function sendNow(parsed, contact) {
    var payload = {
      number: contact.number,
      name: contact.name || parsed.recipient || '',
      message: parsed.message || '',
      autoSend: autoSendEnabled()
    };
    if (parsed.when) {
      payload.at = parsed.when.at;
      var sr = B.whatsappSchedule ? B.whatsappSchedule(payload) : null;
      if (!sr || sr.ok === false) return { ok: false, error: (sr && sr.error) || 'schedule-failed' };
      rememberAlias(parsed.recipient, contact);
      setTimeout(refreshUI, 150);
      return {
        ok: true, scheduled: true, at: sr.at || parsed.when.at, exact: sr.exact !== false,
        needsExactPermission: !!sr.needsExactPermission, id: sr.id,
        notifications: sr.notifications, fullScreen: sr.fullScreen,
        name: payload.name, number: payload.number, message: payload.message
      };
    }
    var r = B.whatsappSend ? B.whatsappSend(payload) : null;
    if (!r || r.ok === false) {
      return { ok: false, error: (r && r.error) || 'send-failed' };
    }
    rememberAlias(parsed.recipient, contact);
    return {
      ok: true, scheduled: false, mode: r.mode || 'chat', name: payload.name,
      number: payload.number, message: payload.message, autoSend: !!r.autoSend,
      needsAccessibility: !!r.needsAccessibility
    };
  }

  function textForSend(res, parsed, contact) {
    var name = res.name || (contact && contact.name) || parsed.recipient;
    var when = parsed.when ? parsed.when.label : '';
    if (res.scheduled) {
      var extra = '';
      if (res.needsExactPermission) {
        extra = '\n\n_For exact timing, allow “Alarms & reminders” in Settings → System → WhatsApp scheduling._';
      } else if (!autoSendEnabled()) {
        extra = '\n\n_Auto-send is off, so I will open the chat at that time for you to press send._';
      }
      if (res.notifications === false) {
        extra += '\n\n_Allow notifications so this scheduled message can reach you._';
      }
      if (res.fullScreen === false) {
        extra += '\n\n_Allow full-screen alerts to show it on the lock screen._';
      }
      return 'Scheduled a **WhatsApp** message to **' + name + '** for **' + when +
        '**. It will fire even if Evoxa is closed.\n\n“' + (parsed.message || '') + '”' + extra;
    }
    if (res.mode === 'auto') {
      return 'Prepared **' + (parsed.message || '') + '** for **' + name + '** on WhatsApp (attempting verified auto-send…).';
    }
    return 'Opened WhatsApp with your message to **' + name + '**:\n\n“' + (parsed.message || '') +
      '”\n\nPress **Send**. To let me send it automatically, enable Evoxa in Accessibility (Settings → System → WhatsApp).';
  }

  function offerSms(parsed, contact, reason) {
    chooser(reason, [
      { label: 'Send as SMS', sub: 'Use your phone’s SMS app', value: 'sms' },
      { label: 'Cancel', sub: 'Do nothing', value: 'cancel' }
    ], function (choice) {
      if (choice === 'sms') {
        var r = B.sms ? B.sms(contact.number, parsed.message || '') : null;
        var t = r && r.ok !== false ? 'Opened your SMS app with the message to **' + (contact.name || parsed.recipient) + '**.' : 'I could not open the SMS app.';
        addBot(t); speak(t);
      } else {
        addBot('Cancelled.');
      }
    });
  }

  function askForNumber(parsed, contactName) {
    pending = { kind: 'number', parsed: parsed, contactName: contactName || parsed.recipient };
    try {
      if (ui && ui.askNumber) ui.askNumber(contactName || parsed.recipient);
    } catch (e) { }
    return 'What is **' + (contactName || parsed.recipient) + '**’s WhatsApp number? Type it with the country code (for example +91 98765 43210).';
  }

  function showChooser(parsed, matches) {
    var options = matches.map(function (c, i) {
      return {
        label: c.name || ('Contact ' + (i + 1)),
        sub: c.number + (c.label && c.label !== 'number' ? ' · ' + c.label : ''),
        value: String(i)
      };
    });
    options.push({ label: 'Someone else', sub: 'Type a different name or number', value: 'other' });
    options.push({ label: 'Cancel', sub: 'Do nothing', value: 'cancel' });

    pending = { kind: 'choose', parsed: parsed, matches: matches, options: options };

    chooser('I found ' + matches.length + ' contacts for “' + parsed.recipient + '”. Which one?', options, function (choice) {
      if (choice === 'cancel') { pending = null; addBot('Cancelled.'); return; }
      if (choice === 'other') {
        pending = null;
        var ask = askForNumber(parsed, parsed.recipient);
        addBot(ask); speak(ask);
        setInputPlaceholder();
        return;
      }
      var c = matches[parseInt(choice, 10)];
      if (!c) return;
      pending = null;
      var res = sendNow(parsed, c);
      var text = res.ok ? textForSend(res, parsed, c) : failureText(res, parsed, c);
      addBot(text); speak(text);
    });

    return 'I found **' + matches.length + ' contacts** for “' + parsed.recipient + '”. Tap the right one above, or tell me the number.';
  }

  function failureText(res, parsed, contact) {
    var err = res && res.error;
    if (err === 'whatsapp-missing') {
      offerSms(parsed, contact, 'WhatsApp is not installed on this phone. I can send this as an SMS instead.');
      return '**WhatsApp isn’t installed** on this phone. I can send the message as an SMS instead — choose above.';
    }
    if (err === 'bad-number') {
      return askForNumber(parsed, parsed.recipient);
    }
    if (err === 'permission') {
      return requestContacts(parsed);
    }
    if (err === 'not-found') {
      return notFound(parsed);
    }
    if (err === 'ambiguous') {
      if (res.matches && res.matches.length) return showChooser(parsed, res.matches);
      return notFound(parsed);
    }
    return 'I could not send that WhatsApp message (' + (err || 'unknown error') + '). You can try again, or send it as an SMS.';
  }

  function requestContacts(parsed) {
    lastPermission = parsed;
    try { if (B.requestContacts) B.requestContacts(); } catch (e) { }
    return 'I need permission to read your contacts so I can find **' + (parsed.recipient || 'that contact') +
      '**. Allow contacts access when Android asks — I will continue automatically. If you would rather not, tell me the phone number instead.';
  }

  function notFound(parsed) {
    pending = { kind: 'number', parsed: parsed, contactName: parsed.recipient };
    chooser('I couldn’t find “' + parsed.recipient + '” in your contacts.', [
      { label: 'Enter a number', sub: 'Type the WhatsApp number', value: 'number' },
      { label: 'Open WhatsApp', sub: 'Search for the contact yourself', value: 'open' },
      { label: 'Cancel', sub: 'Do nothing', value: 'cancel' }
    ], function (choice) {
      if (choice === 'number') {
        try { if (ui && ui.askNumber) ui.askNumber(parsed.recipient); } catch (e) { }
        setInputPlaceholder();
        return;
      }
      if (choice === 'open') {
        pending = null;
        var r = B.openApp ? B.openApp('WhatsApp') : null;
        addBot(r && r.ok ? 'Opening WhatsApp.' : 'I could not open WhatsApp.');
        return;
      }
      pending = null;
      addBot('Cancelled.');
    });
    return 'I couldn’t find **' + parsed.recipient + '** in your contacts. Tell me the number, or choose an option above.';
  }

  function setInputPlaceholder() {
    try {
      if (ui && ui.inputPlaceholder) ui.inputPlaceholder('Type the WhatsApp number…');
    } catch (e) { }
  }

  function executeSend(parsed) {
    if (!parsed.message) {
      pending = { kind: 'message', parsed: parsed };
      return 'What should I say to **' + parsed.recipient + '**?';
    }
    var r = lookup(parsed.recipient);
    if (!r.ok) return failureText(r, parsed, null);
    var res = sendNow(parsed, r.contact);
    if (!res.ok) return failureText(res, parsed, r.contact);
    return textForSend(res, parsed, r.contact);
  }

  // -------------------------------------------------------------- schedules

  function scheduleList() {
    try {
      var r = B.whatsappSchedules ? B.whatsappSchedules() : null;
      return (r && r.schedules) || [];
    } catch (e) { return []; }
  }

  function listText() {
    var list = scheduleList().filter(function (s) { return s.at > Date.now() - 60000; });
    list.sort(function (a, b) { return a.at - b.at; });
    if (!list.length) return 'You have no scheduled WhatsApp messages.';
    return '**Scheduled WhatsApp messages**\n\n' + list.map(function (s, i) {
      return (i + 1) + '. **' + (s.name || 'Contact') + '** · ' + formatWhen(s.at) + '\n   “' + (s.message || '') + '”';
    }).join('\n\n') + '\n\nSay “cancel WhatsApp message to <name>” or use Settings → System → WhatsApp.';
  }

  function cancelText(name) {
    var list = scheduleList();
    if (!list.length) return 'There are no scheduled WhatsApp messages to cancel.';
    var key = normKey(name);
    var hit = list.filter(function (s) {
      if (!key) return true;
      return normKey(s.name) === key || normKey(s.name).indexOf(key) >= 0 || digitsOf(s.number) === digitsOf(name);
    });
    if (!hit.length) return 'I could not find a scheduled message for “' + name + '”.';
    var ok = 0;
    hit.forEach(function (s) { if (B.whatsappCancel && B.whatsappCancel(s.id).ok) ok++; });
    setTimeout(refreshUI, 150);
    return ok
      ? 'Cancelled ' + ok + ' scheduled WhatsApp message' + (ok === 1 ? '' : 's') + (name ? ' for **' + name + '**' : '') + '.'
      : 'I could not cancel that scheduled message.';
  }

  // ---------------------------------------------------------------- replies

  function hasPending() { return !!pending; }

  function matchChoice(text) {
    var t = String(text || '').trim().toLowerCase();
    if (!t) return -1;
    var num = /^(\d{1,2})(?:st|nd|rd|th)?$/.exec(t);
    if (num && pending.matches) {
      var idx = parseInt(num[1], 10) - 1;
      return idx >= 0 && idx < pending.matches.length ? idx : -1;
    }
    if (/^(first|pehla|pehli|1st)\b/.test(t)) return pending.matches && pending.matches.length ? 0 : -1;
    if (/^(second|doosra|doosri|2nd)\b/.test(t)) return pending.matches && pending.matches.length > 1 ? 1 : -1;
    if (/^(third|teesra|3rd)\b/.test(t)) return pending.matches && pending.matches.length > 2 ? 2 : -1;
    if (pending.matches) {
      for (var i = 0; i < pending.matches.length; i++) {
        var c = pending.matches[i];
        if (normKey(c.name) === normKey(t) || digitsOf(c.number) === digitsOf(t)) return i;
      }
    }
    return -1;
  }

  function consumeReply(text) {
    if (!pending) return null;
    var t = String(text || '').trim();
    if (!t) return null;
    if (/^(cancel|stop|never ?mind|forget it|chhodo|rehne do)\b/i.test(t)) {
      pending = null;
      return { text: 'Cancelled.' };
    }

    // A fresh WhatsApp command should supersede a half-finished number/choice
    // prompt instead of being rejected as "not a phone number".
    if (pending.kind !== 'message' && isWhatsApp(t) &&
        /\b(?:send|bhej|message|msg|text|whats\s?app)\b/i.test(t) && !looksLikeNumber(t)) {
      pending = null;
      return null;
    }

    if (pending.kind === 'choose') {
      var idx = matchChoice(t);
      if (idx >= 0 && pending.matches && pending.matches[idx]) {
        var c = pending.matches[idx];
        var parsed = pending.parsed;
        pending = null;
        var res = sendNow(parsed, c);
        return { text: res.ok ? textForSend(res, parsed, c) : failureText(res, parsed, c) };
      }
      pending = null;
      return null;
    }

    if (pending.kind === 'number') {
      if (looksLikeNumber(t)) {
        var parsed2 = pending.parsed;
        var contact = { name: pending.contactName || parsed2.recipient, number: t.replace(/[^\d+]/g, ''), digits: digitsOf(t), label: 'number' };
        pending = null;
        saveExplicitAlias(contact.name, contact.number);
        var res2 = sendNow(parsed2, contact);
        return { text: res2.ok ? textForSend(res2, parsed2, contact) : failureText(res2, parsed2, contact) };
      }
      if (pending.kind === 'number' && /^(open|whatsapp)\b/i.test(t)) {
        var p3 = pending.parsed;
        pending = null;
        var r3 = B.openApp ? B.openApp('WhatsApp') : null;
        return { text: r3 && r3.ok ? 'Opening WhatsApp.' : 'I could not open WhatsApp.' };
      }
      return { text: 'That does not look like a phone number. Send it with the country code, or say “cancel”.' };
    }

    if (pending.kind === 'message') {
      var parsed3 = pending.parsed;
      parsed3.message = t;
      pending = null;
      var r4 = lookup(parsed3.recipient);
      if (!r4.ok) return { text: failureText(r4, parsed3, null) };
      var res4 = sendNow(parsed3, r4.contact);
      return { text: res4.ok ? textForSend(res4, parsed3, r4.contact) : failureText(res4, parsed3, r4.contact) };
    }

    pending = null;
    return null;
  }

  // ------------------------------------------------------------- entrypoints

  function handle(text) {
    var parsed = parse(text);
    if (!parsed) return null;

    if (parsed.kind === 'list') return { text: listText() };
    if (parsed.kind === 'cancel') return { text: cancelText(parsed.name) };
    if (parsed.kind === 'save') {
      if (looksLikeNumber(parsed.number)) {
        saveExplicitAlias(parsed.name, parsed.number);
        return { text: 'Saved **' + parsed.name + '** as a WhatsApp contact. I’ll use this number from now on.' };
      }
      return { text: 'That does not look like a phone number.' };
    }
    if (parsed.kind === 'invalid') {
      return { text: 'Tell me who to message and what to say, for example: “Send Hello to Maa on WhatsApp” or “WhatsApp Maa at 8 pm saying I’ll be late”.' };
    }
    if (parsed.kind === 'send') return { text: executeSend(parsed) };
    return null;
  }

  function onContacts(granted) {
    if (!lastPermission) return null;
    var parsed = lastPermission;
    lastPermission = null;
    if (granted) {
      var text = executeSend(parsed);
      return { text: text };
    }
    var name = parsed.recipient;
    pending = { kind: 'number', parsed: parsed, contactName: name };
    try { if (ui && ui.askNumber) ui.askNumber(name); } catch (e) { }
    setInputPlaceholder();
    return { text: 'Contacts permission was denied. No problem — tell me **' + name + '**’s WhatsApp number and I’ll send it there.' };
  }

  function toolContacts(args) {
    var r = lookup(args.query || args.name || args.contact || '');
    if (!r.ok) {
      return {
        ok: false,
        error: r.error,
        query: r.query,
        matches: (r.matches || []).map(function (c) { return { name: c.name, number: c.number, label: c.label }; })
      };
    }
    return { ok: true, contact: { name: r.contact.name, number: r.contact.number, label: r.contact.label } };
  }

  function toolSend(args) {
    args = args || {};
    var to = String(args.to || args.contact || args.name || args.recipient || '').trim();
    var message = String(args.message || args.text || args.body || '').trim();
    var whenText = String(args.when || args.at_text || '').trim();
    if (!to) return { ok: false, error: 'missing-contact', hint: 'Ask the user who to message.' };
    if (!message) return { ok: false, error: 'missing-message', hint: 'Ask what the message should say.' };

    var when = null;
    if (whenText) {
      when = extractWhen(whenText);
      if (!when) {
        // Accept a natural-language time even if the tool put it in "when".
        when = extractWhen('at ' + whenText);
      }
    }
    if (!when && args.at) {
      var atMs = typeof args.at === 'number' ? args.at : parseInt(args.at, 10);
      if (atMs > 0) {
        if (atMs < 100000000000) atMs = (atMs < 1000000000 ? Date.now() + atMs * 1000 : atMs * 1000);
        when = { at: atMs, label: formatWhen(atMs) };
      }
    }
    if (!when && args.delaySeconds) {
      var sec = parseInt(args.delaySeconds, 10);
      if (sec > 0) {
        var t2 = Date.now() + sec * 1000;
        when = { at: t2, label: formatWhen(t2) };
      }
    }

    var parsed = { recipient: to, message: message, when: when, raw: '' };
    var r = lookup(to);
    if (!r.ok) {
      if (r.error === 'permission') {
        lastPermission = parsed;
        try { if (B.requestContacts) B.requestContacts(); } catch (e) { }
      }
      return {
        ok: false, error: r.error, query: to,
        matches: (r.matches || []).map(function (c) { return { name: c.name, number: c.number, label: c.label }; }),
        hint: r.error === 'ambiguous' ? 'Ask the user which contact they mean, then call again with the exact name or number.'
          : r.error === 'not-found' ? 'Ask the user for the phone number or the exact saved contact name.'
          : r.error === 'permission' ? 'Contacts permission is needed; ask the user to allow it.'
          : undefined
      };
    }
    var res = sendNow(parsed, r.contact);
    if (!res.ok) return { ok: false, error: res.error, query: to };
    lastToolResult = res;
    return {
      ok: true, scheduled: !!res.scheduled, at: res.at, when: when ? when.label : '',
      name: res.name, number: res.number, mode: res.mode || (res.scheduled ? 'scheduled' : 'chat'),
      title: res.scheduled ? 'WhatsApp message scheduled' : (res.mode === 'auto' ? 'WhatsApp send attempted' : 'WhatsApp chat opened'),
      summary: res.scheduled
        ? 'Scheduled a WhatsApp message to ' + res.name + ' for ' + (when ? when.label : 'later') + '.'
        : (res.mode === 'auto'
          ? 'Opened WhatsApp for ' + res.name + ' and queued Accessibility Send (awaiting composer-clear verification).'
          : 'Opened WhatsApp with a ready-to-send message for ' + res.name + ' — tap Send in WhatsApp.')
    };
  }

  function toolSchedules() {
    var list = scheduleList().filter(function (s) { return s.at > Date.now() - 60000; });
    list.sort(function (a, b) { return a.at - b.at; });
    return {
      ok: true,
      schedules: list.map(function (s) {
        return { id: s.id, name: s.name, number: s.number, message: s.message, at: s.at, when: formatWhen(s.at) };
      })
    };
  }

  function toolCancel(args) {
    args = args || {};
    var name = String(args.to || args.name || args.contact || '').trim();
    var list = scheduleList();
    var key = normKey(name);
    var hit = list.filter(function (s) {
      if (!key) return true;
      return normKey(s.name) === key || normKey(s.name).indexOf(key) >= 0 ||
        (digitsOf(s.number) && digitsOf(s.number) === digitsOf(name));
    });
    var ok = 0;
    hit.forEach(function (s) { if (B.whatsappCancel && B.whatsappCancel(s.id).ok) ok++; });
    setTimeout(refreshUI, 150);
    return { ok: ok > 0, cancelled: ok, total: hit.length, name: name };
  }

  window.EvoxaWA = {
    configure: configure,
    parse: parse,
    handle: handle,
    hasPending: hasPending,
    consumeReply: consumeReply,
    onContacts: onContacts,
    isWhatsApp: isWhatsApp,
    lookup: lookup,
    toolSend: toolSend,
    toolContacts: toolContacts,
    toolSchedules: toolSchedules,
    toolCancel: toolCancel,
    listSchedules: scheduleList,
    formatWhen: formatWhen,
    extractWhen: extractWhen,
    normKey: normKey,
    deleteAlias: function (key) {
      var a = aliasMap();
      delete a[key];
      saveAll();
      refreshUI();
    },
    clearPending: function () { pending = null; }
  };
})();
