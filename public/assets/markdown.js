/* ============================================================
   senara — markdown renderer + code block highlighter + copy
   Zero dependencies, offline, safe-by-default (escape first).
   Exposes window.SenaraMD = { render, escapeHtml, highlight, copyText }
   ============================================================ */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SenaraMD = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  /* ---------------- escaping ---------------- */
  var ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC_MAP[c]; });
  }

  /* ---------------- language normalisation ---------------- */
  function normLang(lang) {
    var l = String(lang || '').trim().toLowerCase();
    if (!l) return '';
    if (l === 'js' || l === 'javascript' || l === 'jsx' || l === 'mjs' || l === 'cjs' || l === 'node' || l === 'ts' || l === 'typescript' || l === 'tsx') return 'js';
    if (l === 'py' || l === 'python' || l === 'python3') return 'python';
    if (l === 'json' || l === 'jsonc' || l === 'json5') return 'json';
    if (l === 'html' || l === 'xml' || l === 'svg' || l === 'xhtml' || l === 'vue') return 'html';
    if (l === 'css' || l === 'scss' || l === 'less') return 'css';
    if (l === 'sh' || l === 'bash' || l === 'shell' || l === 'shellscript' || l === 'zsh' || l === 'console' || l === 'terminal') return 'shell';
    if (l === 'sql' || l === 'mysql' || l === 'postgresql' || l === 'sqlite') return 'sql';
    return l;
  }
  var LANG_LABEL = {
    js: 'JavaScript', python: 'Python', json: 'JSON', html: 'HTML',
    css: 'CSS', shell: 'Shell', sql: 'SQL',
  };

  /* ---------------- tokenizer core ---------------- */
  function rule(src, cls, test) {
    return { re: new RegExp(src, 'y'), cls: cls, test: test || null };
  }
  function tokenize(code, rules) {
    var out = [];
    var i = 0;
    var plainStart = 0;
    var n = code.length;
    while (i < n) {
      var hit = null;
      for (var r = 0; r < rules.length; r++) {
        var ru = rules[r];
        ru.re.lastIndex = i;
        var m = ru.re.exec(code);
        if (m && m[0].length > 0) {
          var cls = ru.test ? ru.test(m[0], code, i) : ru.cls;
          hit = { end: i + m[0].length, text: m[0], cls: cls };
          break;
        }
      }
      if (hit) {
        if (i > plainStart) out.push(esc(code.slice(plainStart, i)));
        out.push(hit.cls ? '<span class="' + hit.cls + '">' + esc(hit.text) + '</span>' : esc(hit.text));
        i = hit.end;
        plainStart = i;
      } else {
        i++;
      }
    }
    if (plainStart < n) out.push(esc(code.slice(plainStart)));
    return out.join('');
  }

  /* ---------------- per-language rules ---------------- */
  var JS_KW = new Set(('break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new return static super switch this throw try typeof var void while with yield async await of get set as type interface enum implements readonly public private protected declare namespace module keyof infer satisfies true false null undefined NaN Infinity').split(' '));
  function jsTokenRules() {
    return [
      rule('\\s+', null),
      rule('/\\*[\\s\\S]*?(?:\\*/|$)', 'hl-com'),
      rule('//[^\\n]*', 'hl-com'),
      rule('"(?:[^"\\\\\\n]|\\\\.)*"?', 'hl-str'),
      rule("'(?:[^'\\\\\\n]|\\\\.)*'?", 'hl-str'),
      rule('`(?:[^`\\\\]|\\\\.)*`?', 'hl-str'),
      { re: /[A-Za-z_$][\w$]*/y, cls: null, test: function (tok, code, i) {
        if (JS_KW.has(tok)) return 'hl-key';
        if (code[i + tok.length] === '(') return 'hl-fn';
        return null;
      } },
      rule('\\b(?:0[xX][0-9a-fA-F]+n?|0[bB][01]+n?|\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?n?)\\b', 'hl-num'),
      rule('[{}()[\\].,;:+\\-*/%=<>!&|^~?]+', null),
    ];
  }

  var PY_KW = new Set(('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case').split(' '));
  var PY_BI = new Set(('print len range str int float bool list dict set tuple open enumerate zip map filter sum min max abs sorted reversed isinstance type object super Exception ValueError TypeError KeyError RuntimeError IndexError StopIteration input repr any all format isinstance issubclass getattr setattr hasattr id iter next').split(' '));
  function pyTokenRules() {
    return [
      rule('\\s+', null),
      rule('#[^\\n]*', 'hl-com'),
      rule('(?:[rRbBuUfF]{0,2})"""[\\s\\S]*?(?:"""|$)', 'hl-str'),
      rule("(?:[rRbBuUfF]{0,2})'''[\\s\\S]*?(?:'''|$)", 'hl-str'),
      rule('(?:[rRbBuUfF]{0,2})"(?:[^"\\\\\\n]|\\\\.)*"?', 'hl-str'),
      rule("(?:[rRbBuUfF]{0,2})'(?:[^'\\\\\\n]|\\\\.)*'?", 'hl-str'),
      { re: /@[A-Za-z_][\w.]*/y, cls: 'hl-fn', test: null },
      { re: /[A-Za-z_][\w]*/y, cls: null, test: function (tok, code, i) {
        if (PY_KW.has(tok)) return 'hl-key';
        if (PY_BI.has(tok)) return 'hl-fn';
        if (code[i + tok.length] === '(') return 'hl-fn';
        return null;
      } },
      rule('\\b(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\\d[\\d_]*(?:\\.\\d[\\d_]*)?(?:[eE][+-]?\\d+)?)\\b', 'hl-num'),
      rule('[{}()[\\].,;:+\\-*/%=<>!&|^~?]+', null),
    ];
  }

  var SQL_KW = new Set(('select from where insert into values update set delete create table alter drop index view join inner left right full outer on as and or not null is in like between group by order having limit offset distinct union all exists case when then else end primary key foreign references default unique check constraint begin commit rollback transaction grant revoke int integer bigint smallint varchar char text date timestamp boolean float double decimal numeric auto_increment engine charset if primary asc desc count sum avg min max').split(' '));
  function sqlTokenRules() {
    return [
      rule('\\s+', null),
      rule('--[^\\n]*', 'hl-com'),
      rule('/\\*[\\s\\S]*?(?:\\*/|$)', 'hl-com'),
      rule("'(?:[^'\\\\]|\\\\.|'')*'?", 'hl-str'),
      rule('"(?:[^"\\\\]|\\\\.|"")*"?', 'hl-str'),
      { re: /[A-Za-z_][\w]*/y, cls: null, test: function (tok) {
        return SQL_KW.has(tok.toLowerCase()) ? 'hl-key' : null;
      } },
      rule('\\b\\d+(?:\\.\\d+)?\\b', 'hl-num'),
      rule('[{}()[\\].,;:+\\-*/%=<>!&|^~?]+', null),
    ];
  }

  function jsonTokenRules() {
    return [
      rule('\\s+', null),
      rule('"(?:[^"\\\\]|\\\\.)*"(?=\\s*:)', 'hl-attr'),
      rule('"(?:[^"\\\\]|\\\\.)*"?', 'hl-str'),
      rule('\\b(?:true|false|null)\\b', 'hl-key'),
      rule('-?\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b', 'hl-num'),
      rule('.', null),
    ];
  }

  function htmlTokenRules() {
    return [
      rule('<!--[\\s\\S]*?(?:-->|$)', 'hl-com'),
      rule('<!\\[CDATA\\[[\\s\\S]*?(?:\\]\\]>|$)', 'hl-str'),
      rule('<!?/?[A-Za-z][\\w:.-]*', 'hl-tag'),
      rule('[A-Za-z_:][\\w:.-]*(?=\\s*=)', 'hl-attr'),
      rule('"[^"]*"?', 'hl-str'),
      rule("'[^']*'?", 'hl-str'),
      rule('&[a-zA-Z#0-9]+;', 'hl-num'),
      rule('\\s+', null),
      rule('[^<>\\s"\'=&]+', null),
      rule('.', null),
    ];
  }

  function cssTokenRules() {
    return [
      rule('\\s+', null),
      rule('/\\*[\\s\\S]*?(?:\\*/|$)', 'hl-com'),
      rule('"[^"]*"?', 'hl-str'),
      rule("'[^']*'?", 'hl-str'),
      rule('@[\\w-]+', 'hl-key'),
      rule('[-A-Za-z][\\w-]*(?=\\s*:)', 'hl-attr'),
      rule('#[0-9a-fA-F]{3,8}\\b', 'hl-num'),
      rule('-?\\d*\\.?\\d+(?:px|em|rem|%|vh|vw|vmin|vmax|s|ms|deg|fr|ch|ex)?', 'hl-num'),
      rule('[-A-Za-z_][\\w-]*', null),
      rule('.', null),
    ];
  }

  var SH_KW = new Set(('if then else elif fi for in do done case esac function while until return export local readonly echo cd ls cat cp mv rm mkdir rmdir touch curl wget sudo apt apt-get yum dnf systemctl service node npm npx pnpm yarn python python3 pip pip3 git chmod chown grep rg sed awk tail head less more sort uniq wc find xargs tar gzip unzip ssh scp rsync docker kubectl env source alias unset set test exit true false').split(' '));
  function shellTokenRules() {
    return [
      rule('\\s+', null),
      rule('#[^\\n]*', 'hl-com'),
      rule('"(?:[^"\\\\]|\\\\.)*"?', 'hl-str'),
      rule("'[^']*'?", 'hl-str'),
      rule('\\$\\{[^}\\n]*\\}|\\$[A-Za-z_][\\w]*|\\$[0-9@#?*!$-]', 'hl-key'),
      rule('--?[A-Za-z][\\w-]*', 'hl-attr'),
      { re: /[A-Za-z_][\w-]*/y, cls: null, test: function (tok) {
        return SH_KW.has(tok) ? 'hl-key' : null;
      } },
      rule('\\b\\d+(?:\\.\\d+)?\\b', 'hl-num'),
      rule('[|&;<>(){}\\[\\],=:+\\-*/%.!~]+', null),
      rule('.', null),
    ];
  }

  function highlight(code, lang) {
    var n = normLang(lang);
    var rules;
    switch (n) {
      case 'js': rules = jsTokenRules(); break;
      case 'python': rules = pyTokenRules(); break;
      case 'json': rules = jsonTokenRules(); break;
      case 'html': rules = htmlTokenRules(); break;
      case 'css': rules = cssTokenRules(); break;
      case 'shell': rules = shellTokenRules(); break;
      case 'sql': rules = sqlTokenRules(); break;
      default: return esc(code);
    }
    return tokenize(String(code == null ? '' : code), rules);
  }

  /* ---------------- inline markdown ---------------- */
  function safeUrl(u) {
    var raw = String(u == null ? '' : u).trim().replace(/&amp;/g, '&');
    if (/^(https?:\/\/|mailto:)/i.test(raw)) return String(u).trim();
    return null;
  }

  function inline(text) {
    if (text == null || text === '') return '';
    var s = esc(text);
    var stash = [];
    function put(html) {
      stash.push(html);
      return '\u0000I' + (stash.length - 1) + '\u0000';
    }

    // inline code
    s = s.replace(/(`+)([^`\n]*?)\1/g, function (m, ticks, code) {
      var c = code;
      if (c.length > 1 && c.charAt(0) === ' ' && c.charAt(c.length - 1) === ' ') c = c.slice(1, -1);
      return put('<code>' + c + '</code>');
    });

    // images -> link with alt text
    s = s.replace(/!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\s*\)/g, function (m, alt, url) {
      var safe = safeUrl(url);
      if (!safe) return alt || m;
      return put('<a href="' + safe + '" target="_blank" rel="noopener noreferrer">' + (alt || safe) + '</a>');
    });

    // links
    s = s.replace(/\[([^\]]+)\]\(\s*([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\s*\)/g, function (m, label, url) {
      var safe = safeUrl(url);
      if (!safe) return label + '（' + url + '）';
      return put('<a href="' + safe + '" target="_blank" rel="noopener noreferrer">' + label + '</a>');
    });

    // bare URLs
    s = s.replace(/(^|[\s(（\[【])((?:https?:\/\/)[^\s<>\u0000"'`]+)/g, function (m, pre, url) {
      var trail = '';
      var tm = /[.,;:!?)）\]】、，。；：！？]+$/.exec(url);
      if (tm) {
        trail = tm[0];
        url = url.slice(0, -trail.length);
      }
      var safe = safeUrl(url);
      if (!safe) return m;
      return pre + put('<a href="' + safe + '" target="_blank" rel="noopener noreferrer">' + url + '</a>') + trail;
    });

    // emphasis / strikethrough
    s = s.replace(/\*\*\*([^*\n]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^\w*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^\w_])_([^_\n]+?)_(?![\w_])/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');

    // restore stashed inline html (nesting up to a few passes)
    for (var pass = 0; pass < 4; pass++) {
      if (s.indexOf('\u0000I') < 0) break;
      s = s.replace(/\u0000I(\d+)\u0000/g, function (m, n) {
        return stash[Number(n)] != null ? stash[Number(n)] : '';
      });
    }
    // drop any leftover sentinels
    s = s.replace(/\u0000I\d+\u0000/g, '');
    return s;
  }

  /* ---------------- block helpers ---------------- */
  var FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`~]*)[^\n]*$/;
  var HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  var HR_RE = /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
  var QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
  var LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  var TABLE_DELIM_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;

  function splitTableRow(line) {
    var s = String(line || '').trim();
    if (s.charAt(0) === '|') s = s.slice(1);
    if (s.length && s.charAt(s.length - 1) === '|' && s.charAt(s.length - 2) !== '\\') s = s.slice(0, -1);
    var cells = [];
    var cur = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '\\' && s.charAt(i + 1) === '|') {
        cur += '|';
        i++;
      } else if (ch === '|') {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  }

  function isDelimiterRow(line) {
    if (!line || line.indexOf('-') < 0) return false;
    if (!TABLE_DELIM_RE.test(line)) return false;
    return line.indexOf('|') >= 0 || /^\s*:?-{2,}:?\s*$/.test(line);
  }

  function isTableStart(lines, i) {
    var a = lines[i], b = lines[i + 1];
    if (a == null || b == null) return false;
    if (a.indexOf('|') < 0) return false;
    return isDelimiterRow(b);
  }

  function isBlockStart(lines, i) {
    var l = lines[i];
    if (l == null) return true;
    if (!l.trim()) return true;
    if (FENCE_RE.test(l)) return true;
    if (HEADING_RE.test(l)) return true;
    if (HR_RE.test(l)) return true;
    if (/^\s{0,3}>/.test(l)) return true;
    if (LIST_RE.test(l)) return true;
    if (isTableStart(lines, i)) return true;
    return false;
  }

  function renderCodeBlock(code, lang) {
    var norm = normLang(lang);
    var rawLabel = String(lang || '').trim();
    var label = rawLabel ? (LANG_LABEL[norm] || rawLabel.slice(0, 24)) : '代码';
    var cls = norm && /^[a-z0-9+#.-]+$/.test(norm) ? ' class="language-' + esc(norm) + '"' : '';
    var body = highlight(code, rawLabel);
    return '<div class="md-code" data-lang="' + esc(rawLabel) + '">' +
      '<div class="md-code-head">' +
      '<span class="md-code-lang">' + esc(label) + '</span>' +
      '<button type="button" class="md-code-copy" data-copy-code aria-label="复制代码">复制</button>' +
      '</div>' +
      '<pre class="md-pre"><code' + cls + '>' + body + '</code></pre>' +
      '</div>';
  }

  function buildContainers(containers) {
    return containers.map(function (c) {
      var isTask = c.items.some(function (it) { return /^\[[ xX]\]\s+/.test(it.text); });
      var tag = c.type === 'ol' ? 'ol' : 'ul';
      var startAttr = (tag === 'ol' && c.start && c.start !== 1) ? ' start="' + c.start + '"' : '';
      var items = c.items.map(function (it) {
        var text = it.text;
        var prefix = '';
        var taskClass = '';
        var tm = /^\[([ xX])\]\s+([\s\S]*)$/.exec(text);
        if (tm) {
          var checked = tm[1].toLowerCase() === 'x';
          prefix = '<input type="checkbox" class="md-task-box" disabled' + (checked ? ' checked' : '') + ' aria-label="' + (checked ? '已完成' : '未完成') + '"> ';
          text = tm[2];
          taskClass = ' class="task-item"';
        }
        var inner = inline(text).replace(/\n/g, '<br>');
        var sub = it.children && it.children.length ? buildContainers(it.children) : '';
        return '<li' + taskClass + '>' + prefix + inner + sub + '</li>';
      }).join('');
      return '<' + tag + startAttr + (isTask ? ' class="task-list"' : '') + '>' + items + '</' + tag + '>';
    }).join('');
  }

  function renderList(lines) {
    var root = { indent: -1, type: null, start: null, items: [], children: [] };
    var stack = [root];
    for (var li = 0; li < lines.length; li++) {
      var raw = lines[li];
      if (!raw.trim()) continue;
      var m = LIST_RE.exec(raw);
      if (!m) {
        var cont = stack[stack.length - 1];
        var target = cont.type ? cont : cont.children[cont.children.length - 1];
        if (target && target.items && target.items.length) {
          target.items[target.items.length - 1].text += '\n' + raw.trim();
        }
        continue;
      }
      var indent = m[1].replace(/\t/g, '    ').length;
      var type = /^[-*+]$/.test(m[2]) ? 'ul' : 'ol';
      var start = type === 'ol' ? parseInt(m[2], 10) : null;
      var text = m[3];

      while (stack.length > 1 && indent < stack[stack.length - 1].indent) stack.pop();
      var top = stack[stack.length - 1];
      var container;

      if (top.indent === -1 || indent > top.indent) {
        var nc = { indent: indent, type: type, start: start, items: [], children: [] };
        if (top.indent === -1) {
          root.children.push(nc);
        } else {
          var lastItem = top.items[top.items.length - 1];
          if (lastItem) lastItem.children.push(nc);
          else root.children.push(nc);
        }
        stack.push(nc);
        container = nc;
      } else if (indent === top.indent) {
        if (top.type !== type) {
          stack.pop();
          var parent = stack[stack.length - 1];
          var sib = { indent: indent, type: type, start: start, items: [], children: [] };
          if (parent.indent === -1) {
            root.children.push(sib);
          } else {
            var pItem = parent.items[parent.items.length - 1];
            if (pItem) pItem.children.push(sib);
            else root.children.push(sib);
          }
          stack.push(sib);
          container = sib;
        } else {
          container = top;
        }
      } else {
        container = top;
      }
      container.items.push({ text: text, children: [] });
    }
    return buildContainers(root.children);
  }

  function renderBlocks(lines) {
    var out = [];
    var i = 0;
    var len = lines.length;
    while (i < len) {
      var line = lines[i];
      if (!line.trim()) { i++; continue; }

      // fenced code block
      var fm = FENCE_RE.exec(line);
      if (fm) {
        var marker = fm[1].charAt(0);
        var flen = fm[1].length;
        var lang = (fm[2] || '').trim();
        var closeRe = new RegExp('^ {0,3}' + (marker === '`' ? '`' : '~') + '{' + flen + ',}[ \\t]*$');
        var buf = [];
        i++;
        while (i < len) {
          if (closeRe.test(lines[i])) { i++; break; }
          buf.push(lines[i]);
          i++;
        }
        out.push(renderCodeBlock(buf.join('\n'), lang));
        continue;
      }

      // heading
      var hm = HEADING_RE.exec(line);
      if (hm) {
        var lv = hm[1].length <= 2 ? 3 : 4;
        out.push('<h' + lv + '>' + inline(hm[2]) + '</h' + lv + '>');
        i++;
        continue;
      }

      // horizontal rule
      if (HR_RE.test(line)) {
        out.push('<hr>');
        i++;
        continue;
      }

      // blockquote
      if (/^\s{0,3}>/.test(line)) {
        var q = [];
        while (i < len && /^\s{0,3}>/.test(lines[i])) {
          q.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
          i++;
        }
        out.push('<blockquote>' + renderBlocks(q) + '</blockquote>');
        continue;
      }

      // table
      if (isTableStart(lines, i)) {
        var header = splitTableRow(lines[i]);
        var delims = splitTableRow(lines[i + 1]);
        var aligns = delims.map(function (c) {
          var left = c.charAt(0) === ':';
          var right = c.charAt(c.length - 1) === ':';
          if (left && right) return 'center';
          if (right) return 'right';
          if (left) return 'left';
          return '';
        });
        i += 2;
        var rows = [];
        while (i < len && lines[i].trim() && lines[i].indexOf('|') >= 0) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        var th = header.map(function (c, idx) {
          var a = aligns[idx] ? ' class="md-align-' + aligns[idx] + '"' : '';
          return '<th' + a + '>' + inline(c) + '</th>';
        }).join('');
        var tb = rows.map(function (r) {
          return '<tr>' + header.map(function (_, idx) {
            var a = aligns[idx] ? ' class="md-align-' + aligns[idx] + '"' : '';
            return '<td' + a + '>' + inline(r[idx] || '') + '</td>';
          }).join('') + '</tr>';
        }).join('');
        out.push('<div class="md-table-wrap"><table><thead><tr>' + th + '</tr></thead><tbody>' + tb + '</tbody></table></div>');
        continue;
      }

      // list
      if (LIST_RE.test(line)) {
        var listLines = [];
        while (i < len) {
          var l = lines[i];
          if (LIST_RE.test(l)) { listLines.push(l); i++; continue; }
          if (!l.trim()) {
            var j = i + 1;
            while (j < len && !lines[j].trim()) j++;
            if (j < len && LIST_RE.test(lines[j])) {
              listLines.push('');
              i = j;
              continue;
            }
            break;
          }
          if (/^\s{2,}\S/.test(l) || /^\s+\S/.test(l)) { listLines.push(l); i++; continue; }
          // lazy continuation of the previous item
          if (!isBlockStart(lines, i)) { listLines.push('    ' + l); i++; continue; }
          break;
        }
        out.push(renderList(listLines));
        continue;
      }

      // paragraph
      var para = [];
      while (i < len) {
        var pl = lines[i];
        if (!pl.trim()) break;
        if (para.length && isBlockStart(lines, i)) break;
        para.push(pl);
        i++;
      }
      out.push('<p>' + inline(para.join('\n')).replace(/\n/g, '<br>') + '</p>');
    }
    return out.join('');
  }

  function render(src, opts) {
    var text = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
    return renderBlocks(text.split('\n'), opts || {});
  }

  /* ---------------- copy ---------------- */
  async function copyText(text, btn) {
    var ok = false;
    var str = String(text == null ? '' : text);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(str);
        ok = true;
      }
    } catch (e) {}
    if (!ok && typeof document !== 'undefined') {
      try {
        var ta = document.createElement('textarea');
        ta.value = str;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch (e) {}
    }
    if (btn) {
      var old = btn.dataset.origLabel || btn.textContent;
      btn.dataset.origLabel = old;
      btn.textContent = ok ? '已复制' : '复制失败';
      btn.classList.toggle('is-copied', ok);
      clearTimeout(Number(btn.dataset.copyTimer || 0));
      btn.dataset.copyTimer = String(setTimeout(function () {
        if (!btn.isConnected) return;
        btn.textContent = old;
        btn.classList.remove('is-copied');
      }, 1500));
    }
    return ok;
  }

  function bindCopy(doc) {
    if (!doc || doc.__senaraMdCopyBound) return;
    doc.__senaraMdCopyBound = true;
    doc.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('[data-copy-code]') : null;
      if (!t) return;
      var wrap = t.closest('.md-code');
      if (!wrap) return;
      var code = wrap.querySelector('code');
      if (!code) return;
      copyText(code.textContent || '', t);
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { bindCopy(document); });
    } else {
      bindCopy(document);
    }
  }

  return {
    render: render,
    escapeHtml: esc,
    highlight: highlight,
    copyText: copyText,
    bindCopy: bindCopy,
  };
});
