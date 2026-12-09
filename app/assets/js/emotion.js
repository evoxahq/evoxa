/* Stream-safe emotion tags for the live companion.
 *
 * The LLM starts every reply with one of [HAPPY] [THINKING] [SURPRISED]
 * [PLAYFUL] [SERIOUS] and may insert one more mid-reply. Tags must never reach
 * the transcript or the TTS voice; they only choose the avatar expression.
 */
(function () {
  'use strict';

  var TAGS = {
    HAPPY: 'happy',
    THINKING: 'thinking',
    SURPRISED: 'surprised',
    PLAYFUL: 'playful',
    SERIOUS: 'serious'
  };
  var RE = /\[(HAPPY|THINKING|SURPRISED|PLAYFUL|SERIOUS)\]/gi;

  /**
   * parse(raw) -> { text, emotion, cues }
   *   text    clean text, safe for display and TTS
   *   emotion last tag seen (or '')
   *   cues    [{ at, emotion, tag }] where at is an index into text
   *
   * While a stream is still arriving, a trailing "[HAPP" is held back so the
   * user never sees half a tag flash in the transcript.
   */
  function parse(raw) {
    var src = String(raw == null ? '' : raw);
    var clean = '';
    var cues = [];
    var emotion = '';
    var last = 0;
    var m;
    RE.lastIndex = 0;
    while ((m = RE.exec(src))) {
      clean += src.slice(last, m.index);
      var tag = m[1].toUpperCase();
      var name = TAGS[tag] || '';
      cues.push({ at: clean.length, emotion: name, tag: tag });
      emotion = name;
      last = RE.lastIndex;
    }
    clean += src.slice(last);
    // Hold back an unfinished tag at the end of the current stream chunk.
    clean = clean.replace(/\[[A-Za-z_]*$/, '');
    clean = clean.replace(/^[ \t]+/, '');
    clean = clean.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n');
    return { text: clean, emotion: emotion, cues: cues };
  }

  function strip(raw) {
    return parse(raw).text;
  }

  function tagFor(emotion) {
    var e = String(emotion || '').toLowerCase();
    for (var k in TAGS) if (TAGS[k] === e) return k;
    return '';
  }

  window.EvoxaEmotion = {
    parse: parse,
    strip: strip,
    tagFor: tagFor,
    emotions: TAGS
  };
})();
