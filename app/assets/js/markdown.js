/* Tiny, dependency-free Markdown renderer tuned for Evoxa replies. */
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function inline(text) {
    var codes = [];
    var s = String(text);
    s = s.replace(/`([^`\n]+)`/g, function (_, c) {
      codes.push(c);
      return '\u0000C' + (codes.length - 1) + '\u0000';
    });
    s = esc(s);
    s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/(^|[\s(])_([^_\n]+)_/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
      '<a class="msg-link" data-url="$2" href="$2" target="_blank" rel="noopener">$1</a>');
    s = s.replace(/(^|[\s>])(https?:\/\/[^\s<)]+)/g,
      '$1<a class="msg-link" data-url="$2" href="$2" target="_blank" rel="noopener">$2</a>');
    s = s.replace(/\u0000C(\d+)\u0000/g, function (_, i) {
      return '<code>' + esc(codes[+i]) + '</code>';
    });
    return s;
  }

  function codeBlock(lang, code, open) {
    var label = (lang || 'code').toLowerCase();
    return '<div class="codeblock' + (open ? ' incomplete' : '') + '">' +
      '<div class="codebar"><span>' + esc(label) + '</span>' +
      '<button class="code-copy" type="button" aria-label="Copy code">copy</button></div>' +
      '<pre><code>' + esc(code.replace(/\n$/, '')) + '</code></pre></div>';
  }

  function render(md) {
    var src = String(md == null ? '' : md).replace(/\r\n/g, '\n');
    var out = [];
    var lines = src.split('\n');
    var i = 0;

    while (i < lines.length) {
      var line = lines[i];

      if (/^\s*```/.test(line)) {
        var fence = line.trim().slice(3).trim();
        var buf = [];
        i++;
        var closed = false;
        while (i < lines.length) {
          if (/^\s*```/.test(lines[i])) { closed = true; i++; break; }
          buf.push(lines[i]); i++;
        }
        out.push(codeBlock(fence, buf.join('\n'), !closed && i >= lines.length));
        continue;
      }

      if (/^\s*$/.test(line)) { out.push(''); i++; continue; }

      if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
        out.push('<hr>'); i++; continue;
      }

      if (/^#{1,6}\s+/.test(line)) {
        var level = line.match(/^#+/)[0].length;
        out.push('<h' + Math.min(level + 1, 6) + '>' +
          inline(line.replace(/^#+\s+/, '')) + '</h' + Math.min(level + 1, 6) + '>');
        i++;
        continue;
      }

      if (/^\s*>\s?/.test(line)) {
        var quote = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quote.push(lines[i].replace(/^\s*>\s?/, '')); i++;
        }
        out.push('<blockquote>' + inline(quote.join(' ')) + '</blockquote>');
        continue;
      }

      if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
        var ordered = /^\s*\d+\./.test(line);
        var items = [];
        while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
          items.push('<li>' + inline(lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, '')) + '</li>');
          i++;
        }
        out.push('<' + (ordered ? 'ol' : 'ul') + '>' + items.join('') + '</' + (ordered ? 'ol' : 'ul') + '>');
        continue;
      }

      if (/^\s*\|.+\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
        var head = line.split('|').slice(1, -1).map(function (c) { return c.trim(); });
        i += 2;
        var rows = [];
        while (i < lines.length && /^\s*\|.+\|\s*$/.test(lines[i])) {
          rows.push(lines[i].split('|').slice(1, -1).map(function (c) { return c.trim(); }));
          i++;
        }
        var table = '<div class="tablewrap"><table><thead><tr>' +
          head.map(function (h) { return '<th>' + inline(h) + '</th>'; }).join('') +
          '</tr></thead><tbody>' +
          rows.map(function (r) {
            return '<tr>' + r.map(function (c) { return '<td>' + inline(c) + '</td>'; }).join('') + '</tr>';
          }).join('') + '</tbody></table></div>';
        out.push(table);
        continue;
      }

      var para = [line];
      i++;
      while (i < lines.length && !/^\s*$/.test(lines[i]) &&
        !/^\s*```/.test(lines[i]) && !/^#{1,6}\s+/.test(lines[i]) &&
        !/^\s*([-*+]|\d+\.)\s+/.test(lines[i]) && !/^\s*>\s?/.test(lines[i]) &&
        !/^\s*(---+|\*\*\*+|___+)\s*$/.test(lines[i]) && !/^\s*\|.+\|\s*$/.test(lines[i])) {
        para.push(lines[i]); i++;
      }
      out.push('<p>' + inline(para.join(' ')) + '</p>');
    }

    return out.join('\n');
  }

  window.Markdown = { render: render, escape: esc };
})();
