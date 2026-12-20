/* EVOXA — Centralized Live Date Resolution, Temporal Context,
 * Search Query Validation Gate & Pipeline Diagnostics */
(function () {
  'use strict';

  var _nowOverride = null; // { ms: number, timezone: string } for deterministic testing
  var _diagLogs = [];
  var _reqSeq = 1;
  var MAX_DIAG_LOGS = 40;

  var MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  function setClockOverride(dateInput, timezone) {
    if (!dateInput) {
      _nowOverride = null;
      return;
    }
    var d = (dateInput instanceof Date) ? dateInput : new Date(dateInput);
    if (isNaN(d.getTime())) throw new Error('Invalid clock override date: ' + dateInput);
    _nowOverride = {
      ms: d.getTime(),
      timezone: String(timezone || '').trim()
    };
  }

  function clearClockOverride() {
    _nowOverride = null;
  }

  function nowDate() {
    return _nowOverride ? new Date(_nowOverride.ms) : new Date();
  }

  function resolveTimezone(opts) {
    opts = opts || {};
    if (_nowOverride && _nowOverride.timezone) return _nowOverride.timezone;
    if (opts.timezone) return String(opts.timezone);
    var userFacts = Array.isArray(opts.userFacts) ? opts.userFacts.join(' ') : '';
    if (/\bindia\b|\bindian\b/i.test(userFacts)) return 'Asia/Kolkata';
    try {
      var sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (sysTz) return sysTz;
    } catch (_) {}
    return 'UTC';
  }

  function formatDateParts(d, timezone) {
    try {
      var parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone || 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(d);
      var map = {};
      parts.forEach(function (p) { map[p.type] = p.value; });
      if (map.year && map.month && map.day) {
        var yr = parseInt(map.year, 10);
        var mo = parseInt(map.month, 10);
        var dy = parseInt(map.day, 10);
        return {
          iso: map.year + '-' + map.month + '-' + map.day,
          year: yr,
          month: mo,
          day: dy,
          monthName: MONTHS[mo - 1] || '',
          human: dy + ' ' + (MONTHS[mo - 1] || '') + ' ' + yr
        };
      }
    } catch (_) {}
    var yr2 = d.getFullYear();
    var mo2 = d.getMonth() + 1;
    var dy2 = d.getDate();
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return {
      iso: yr2 + '-' + pad(mo2) + '-' + pad(dy2),
      year: yr2,
      month: mo2,
      day: dy2,
      monthName: MONTHS[mo2 - 1] || '',
      human: dy2 + ' ' + (MONTHS[mo2 - 1] || '') + ' ' + yr2
    };
  }

  function extractExplicitYears(text) {
    var s = String(text || '');
    var out = [];
    var seen = {};
    var m;
    var re = /\b((?:19|20)\d{2})\b/g;
    while ((m = re.exec(s))) {
      var y = parseInt(m[1], 10);
      if (!seen[y]) { seen[y] = true; out.push(y); }
    }
    return out;
  }

  function detectDomainEvent(low, curParts, tz) {
    var dCur = new Date(curParts.year, curParts.month - 1, curParts.day);
    var isYesterday = /\byesterday\b/.test(low);
    var isTomorrow = /\btomorrow\b/.test(low);
    var isLastYear = /\blast year\b/.test(low);
    var isCurrentRel = /\b(today'?s?|tonight|now|right now|latest|recent(?:ly)?|this week|this month|this year|current(?:ly)?)\b/.test(low);

    var target = new Date(dCur.getTime());
    if (isYesterday) target.setDate(target.getDate() - 1);
    else if (isTomorrow) target.setDate(target.getDate() + 1);
    else if (isLastYear) target.setFullYear(target.getFullYear() - 1);

    var targetParts = formatDateParts(target, tz);
    var explicitYears = extractExplicitYears(low);
    var isHistoricalRequested = explicitYears.some(function (y) { return y < curParts.year; }) || isLastYear;

    // Sports Auction domain awareness (e.g. Dec IPL auction maps to next year's season)
    var isIpl = /\b(ipl|indian premier league|rcb|royal challengers|csk|chennai super kings|mumbai indians|kkr|srh|pbks|lsg|gt)\b/.test(low);
    var isAuction = /\b(auction|bought|purchased|sold|bid|retentions?|retained|released|unsold|purse)\b/.test(low);

    var competition = isIpl ? 'IPL' : '';
    var franchise = '';
    if (/\b(rcb|royal challengers bengaluru|royal challengers bangalore)\b/.test(low)) {
      franchise = 'Royal Challengers Bengaluru';
    } else if (/\b(csk|chennai super kings)\b/.test(low)) {
      franchise = 'Chennai Super Kings';
    } else if (/\b(mi|mumbai indians)\b/.test(low)) {
      franchise = 'Mumbai Indians';
    } else if (/\b(kkr|kolkata knight riders)\b/.test(low)) {
      franchise = 'Kolkata Knight Riders';
    }

    var seasonYear = explicitYears.length
      ? explicitYears[0]
      : (isIpl && isAuction && !isHistoricalRequested && targetParts.month >= 10
        ? targetParts.year + 1
        : targetParts.year);

    var relativeTag = isYesterday ? 'yesterday'
      : isTomorrow ? 'tomorrow'
      : isLastYear ? 'last_year'
      : /\bthis week\b/.test(low) ? 'this_week'
      : /\blast week\b/.test(low) ? 'last_week'
      : /\bthis month\b/.test(low) ? 'this_month'
      : /\blast month\b/.test(low) ? 'last_month'
      : /\bthis year\b/.test(low) ? 'this_year'
      : /\bupcoming\b/.test(low) ? 'upcoming'
      : isCurrentRel ? 'current'
      : 'unspecified';

    return {
      relativeTag: relativeTag,
      isTimeSensitive: isCurrentRel || isYesterday || isTomorrow || isLastYear || isAuction || /\b(release|news|headlines|upcoming|latest|current|schedule|score|price|winner)\b/.test(low),
      isHistoricalRequested: isHistoricalRequested,
      explicitYears: explicitYears,
      eventDate: targetParts,
      isAuction: isIpl && isAuction,
      competition: competition,
      franchise: franchise,
      seasonYear: seasonYear
    };
  }

  function resolveTemporalContext(userText, opts) {
    opts = opts || {};
    var tz = resolveTimezone(opts);
    var now = nowDate();
    var cur = formatDateParts(now, tz);
    var low = String(userText || '').toLowerCase();
    var ev = detectDomainEvent(low, cur, tz);

    var allowedYears = {};
    ev.explicitYears.forEach(function (y) { allowedYears[y] = true; });
    allowedYears[cur.year] = true;
    allowedYears[ev.eventDate.year] = true;
    if (ev.seasonYear) allowedYears[ev.seasonYear] = true;
    // Allow upcoming next year for release/launch queries unless historical explicit year was given
    if (!ev.isHistoricalRequested) {
      allowedYears[cur.year + 1] = true;
    }

    var scopeKey = [
      ev.competition || 'general',
      ev.franchise || 'any',
      ev.isAuction ? 'auction' : 'std',
      ev.explicitYears.length ? ('yr-' + ev.explicitYears.join(',')) : cur.iso,
      ev.seasonYear ? ('season-' + ev.seasonYear) : ''
    ].filter(Boolean).join('|');

    return {
      currentDateISO: cur.iso,
      currentDateHuman: cur.human,
      currentYear: cur.year,
      currentMonth: cur.month,
      currentDay: cur.day,
      timezone: tz,
      relativeTag: ev.relativeTag,
      isTimeSensitive: ev.isTimeSensitive,
      isHistoricalRequested: ev.isHistoricalRequested,
      explicitYears: ev.explicitYears.slice(),
      allowedYears: Object.keys(allowedYears).map(function (y) { return parseInt(y, 10); }),
      eventDateISO: ev.eventDate.iso,
      eventDateHuman: ev.eventDate.human,
      isAuction: ev.isAuction,
      competition: ev.competition,
      franchise: ev.franchise,
      seasonYear: ev.seasonYear,
      cacheScopeKey: scopeKey
    };
  }

  function extractQueryTopicTerms(text) {
    return String(text || '').toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(function (w) {
        return w.length >= 3 && !/^(the|and|for|with|from|this|that|today|yesterday|latest|current|actual|exact|details|full|what|which|when|where|did|buy|bought|movie|film|news|search|tell|give|please|about|how|can|you)$/.test(w);
      });
  }

  function buildValidatedSearchQueries(originalQuery, tCtx) {
    var orig = String(originalQuery || '').trim();
    if (!orig) return [];
    var low = orig.toLowerCase();

    if (tCtx && tCtx.isAuction) {
      var shortTeam = /\b(csk|chennai)\b/.test(low) ? 'CSK'
        : /\b(mi|mumbai)\b/.test(low) ? 'MI'
        : /\b(kkr|kolkata)\b/.test(low) ? 'KKR'
        : 'RCB';
      if (tCtx.isHistoricalRequested && tCtx.explicitYears.length) {
        return [
          shortTeam + ' ' + tCtx.competition + ' ' + tCtx.explicitYears[0] + ' auction players bought price list',
          orig
        ];
      }
      var q1 = shortTeam + ' ' + tCtx.competition + ' ' + tCtx.seasonYear + ' auction players bought ' + tCtx.eventDateHuman;
      var q2 = shortTeam + ' ' + tCtx.competition + ' ' + tCtx.seasonYear + ' auction sold players prices';
      return [q1, q2];
    }

    if (/\brelease|\bdoomsday\b|\beetha\b|\bmovie\b|\bfilm\b/i.test(low)) {
      var stripped = orig
        .replace(/^(?:when is|what is|tell me)\s+/i, '')
        .replace(/[:?"“”]+/g, ' ')
        .replace(/\breleasing in\b/gi, 'release date in')
        .replace(/\s+/g, ' ')
        .trim();
      if (!tCtx || !tCtx.explicitYears.length) {
        if (!/\b20\d{2}\b/.test(stripped) && /\b(movie|film)\b/i.test(low) && stripped.split(' ').length <= 5) {
          var base = stripped.replace(/\bmovie\b/i, '').trim();
          var withRel = /\brelease\b/i.test(base) ? (base + ' ' + (tCtx ? tCtx.currentYear : '')) : (base + ' movie release date ' + (tCtx ? tCtx.currentYear : ''));
          return [withRel.replace(/\s+/g, ' ').trim(), stripped];
        }
      }
      return [stripped, orig];
    }

    if (tCtx && tCtx.explicitYears.length) {
      return [orig];
    }

    if (tCtx && /\b(today|today'?s|yesterday|latest|breaking|right now)\b/i.test(low)) {
      if (/\bnews\b/i.test(low)) {
        var regionPrefix = tCtx.timezone === 'Asia/Kolkata' ? 'India ' : '';
        return ['latest news headlines ' + regionPrefix + tCtx.eventDateHuman];
      }
    }

    return [orig];
  }

  function validateAndNormalizeQuery(originalUserQuery, candidateQuery, tCtx) {
    var orig = String(originalUserQuery || candidateQuery || '').trim();
    var cand = String(candidateQuery || orig || '').trim();
    var reasons = [];
    var rejected = false;

    if (!cand) {
      return {
        ok: true,
        original_query: orig,
        normalized_query: orig,
        rejected: false,
        reasons: []
      };
    }

    tCtx = tCtx || resolveTemporalContext(orig);
    var candYears = extractExplicitYears(cand);
    var origYears = extractExplicitYears(orig);

    // 1. Check unsupported years (e.g. LLM/rewriter injected 2024 into today's 2026 query)
    for (var i = 0; i < candYears.length; i++) {
      var y = candYears[i];
      if (tCtx.allowedYears.indexOf(y) < 0 && origYears.indexOf(y) < 0) {
        rejected = true;
        reasons.push('unsupported_year:' + y);
      }
    }

    // 2. Check cross-conversation entity bleed when originalUserQuery has distinct subject
    if (orig && cand !== orig) {
      var origTerms = extractQueryTopicTerms(orig);
      var candLow = cand.toLowerCase();
      var bleedKeywords = ['doomsday', 'avengers', 'marvel'];
      bleedKeywords.forEach(function (bk) {
        if (candLow.indexOf(bk) >= 0 && orig.toLowerCase().indexOf(bk) < 0 && origTerms.length >= 1) {
          rejected = true;
          reasons.push('cross_topic_bleed:' + bk);
        }
      });
      // Ensure at least one core entity term from orig survives when orig is specific
      if (origTerms.length >= 1 && !origTerms.some(function (t) { return candLow.indexOf(t) >= 0; })) {
        // Also allow expansion aliases (rcb -> royal challengers)
        var aliasMatch = (/\brcb\b/i.test(orig) && /royal challengers/i.test(cand)) ||
          (/\bipl\b/i.test(orig) && /indian premier league/i.test(cand));
        if (!aliasMatch) {
          rejected = true;
          reasons.push('subject_drift');
        }
      }
    }

    var normalized = cand;
    if (rejected) {
      var cleanBase = orig
        .replace(/^(tell me exact actual latest details|tell me latest details|exact actual latest details)\s*(of|for|about)?\s*/i, '')
        .trim() || orig;
      var rebuilt = buildValidatedSearchQueries(cleanBase, tCtx);
      normalized = rebuilt[0] || cleanBase;
    } else if (tCtx.isAuction && !tCtx.isHistoricalRequested && /\btoday'?s\b/i.test(normalized) && !/\b202[67]\b/.test(normalized)) {
      normalized = buildValidatedSearchQueries(normalized, tCtx)[0] || normalized;
    }

    return {
      ok: true,
      original_query: orig,
      normalized_query: normalized,
      rejected: rejected,
      reasons: reasons,
      temporal: tCtx
    };
  }

  function parseFlexibleDateISO(rawDateStr) {
    var s = String(rawDateStr || '').trim().replace(/(\d)(st|nd|rd|th)\b/gi, '$1').replace(/,/g, '');
    if (!s) return '';
    var isoM = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (isoM) return isoM[1] + '-' + isoM[2] + '-' + isoM[3];

    var monMap = {
      jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
      apr: 4, april: 4, may: 5, jun: 6, june: 6,
      jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
      oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
    };
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };

    var m1 = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(s);
    if (m1 && monMap[m1[2].toLowerCase()]) {
      return m1[3] + '-' + pad(monMap[m1[2].toLowerCase()]) + '-' + pad(parseInt(m1[1], 10));
    }
    var m2 = /^([A-Za-z]+)\s+(\d{1,2})\s+(\d{4})$/.exec(s);
    if (m2 && monMap[m2[1].toLowerCase()]) {
      return m2[3] + '-' + pad(monMap[m2[1].toLowerCase()]) + '-' + pad(parseInt(m2[2], 10));
    }
    return '';
  }

  function compareDateToToday(rawDateStr, tCtx) {
    var iso = parseFlexibleDateISO(rawDateStr);
    if (!iso) return { iso: '', relation: 'unknown', diffDays: null };
    tCtx = tCtx || resolveTemporalContext('');
    var refIso = tCtx.currentDateISO;
    var t1 = Date.parse(iso + 'T00:00:00Z');
    var t2 = Date.parse(refIso + 'T00:00:00Z');
    if (isNaN(t1) || isNaN(t2)) return { iso: iso, relation: 'unknown', diffDays: null };
    var diffDays = Math.round((t1 - t2) / 86400000);
    return {
      iso: iso,
      relation: diffDays < 0 ? 'past' : diffDays === 0 ? 'today' : 'future',
      diffDays: diffDays
    };
  }

  function startDiagnosticRequest(originalQuery, tCtx) {
    var reqId = 'req_' + Date.now() + '_' + (_reqSeq++);
    var rec = {
      requestId: reqId,
      startedAt: new Date().toISOString(),
      originalQuery: String(originalQuery || ''),
      deviceDateISO: tCtx ? tCtx.currentDateISO : '',
      timezone: tCtx ? tCtx.timezone : '',
      resolvedTemporal: tCtx || null,
      generatedQueries: [],
      rejectedQueries: [],
      sentQueries: [],
      searchProviders: [],
      sourceUrls: [],
      eventDates: [],
      verificationStatus: 'PENDING',
      cacheDecision: ''
    };
    _diagLogs.push(rec);
    if (_diagLogs.length > MAX_DIAG_LOGS) _diagLogs = _diagLogs.slice(-MAX_DIAG_LOGS);
    return rec;
  }

  function updateDiagnostic(reqId, patch) {
    for (var i = _diagLogs.length - 1; i >= 0; i--) {
      if (_diagLogs[i].requestId === reqId) {
        Object.assign(_diagLogs[i], patch || {});
        return _diagLogs[i];
      }
    }
    return null;
  }

  function getDiagnostics() {
    return _diagLogs.map(function (x) { return JSON.parse(JSON.stringify(x)); });
  }

  window.EvoxaTemporal = {
    setClockOverride: setClockOverride,
    clearClockOverride: clearClockOverride,
    nowDate: nowDate,
    resolveTimezone: resolveTimezone,
    resolveTemporalContext: resolveTemporalContext,
    extractExplicitYears: extractExplicitYears,
    buildValidatedSearchQueries: buildValidatedSearchQueries,
    validateAndNormalizeQuery: validateAndNormalizeQuery,
    parseFlexibleDateISO: parseFlexibleDateISO,
    compareDateToToday: compareDateToToday,
    startDiagnosticRequest: startDiagnosticRequest,
    updateDiagnostic: updateDiagnostic,
    getDiagnostics: getDiagnostics
  };
})();
