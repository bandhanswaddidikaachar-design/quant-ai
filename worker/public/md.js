/* Quanty markdown renderer. Escape-first: model output never becomes raw HTML.
   Exposes globalThis.QuantyMD = { render, inline, esc } (also as the pre-rebrand QuantiMD). */
(function (root) {
  'use strict';

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

  const RE = {
    fence: /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/,
    heading: /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/,
    hr: /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/,
    quote: /^ {0,3}> ?/,
    item: /^( *)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/,
    tableSep: /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/,
  };

  const spaces = (l) => l.match(/^ */)[0].length;
  const untab = (l) => l.replace(/\t/g, '    ');

  function emph(s) {
    return s
      .replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
      .replace(/(^|[^\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])/g, '$1<em>$2</em>')
      .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/g, '$1<em>$2</em>');
  }

  // Inline markdown. Code spans and links are swapped for placeholders before escaping.
  function inline(src) {
    const codes = [];
    const links = [];
    let s = String(src).replace(/[\u0000\u0001]/g, '');
    s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (m, t, c) => {
      const body = c.length > 2 && c[0] === ' ' && c[c.length - 1] === ' ' ? c.slice(1, -1) : c;
      codes.push('<code>' + esc(body) + '</code>');
      return '\u0000' + (codes.length - 1) + '\u0000';
    });
    const link = (href, html) => {
      links.push('<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer nofollow">' + html + '</a>');
      return '\u0001' + (links.length - 1) + '\u0001';
    };
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, t, u) => link(u, emph(esc(t))));
    s = s.replace(/<(https?:\/\/[^\s<>]+)>/g, (m, u) => link(u, esc(u)));
    s = s.replace(/(^|[\s(\[])(https?:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]*_~])/g, (m, pre, u) => pre + link(u, esc(u)));
    s = emph(esc(s)).replace(/\n/g, '<br>');
    return s
      .replace(/\u0001(\d+)\u0001/g, (m, i) => links[+i])
      .replace(/\u0000(\d+)\u0000/g, (m, i) => codes[+i]);
  }

  function codeBlock(lang, code, closed) {
    const l = lang.toLowerCase().replace(/[^\w+#.-]/g, '').slice(0, 24);
    const looksHtml = /^\s*(<!doctype html|<html[\s>])/i.test(code);
    const looksSvg = /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(code);
    const canPreview = closed && (l === 'html' || l === 'htm' || l === 'svg' || ((l === 'xml' || !l) && (looksSvg || looksHtml)));
    return '<div class="code" data-lang="' + esc(l) + '"><div class="code-head"><span class="code-lang">' + esc(l || 'code') +
      '</span><span class="code-acts">' +
      (canPreview ? '<button type="button" class="code-btn" data-act="preview">Preview</button>' : '') +
      '<button type="button" class="code-btn" data-act="copy">Copy</button></span></div><pre><code>' + esc(code) + '</code></pre></div>';
  }

  function cells(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const out = [];
    let cur = '';
    let inCode = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
      if (ch === '`') inCode = !inCode;
      if (ch === '|' && !inCode) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur.trim());
    return out;
  }

  function isTableStart(lines, i) {
    return i + 1 < lines.length && lines[i].includes('|') && lines[i + 1].includes('|') && lines[i + 1].includes('-') && RE.tableSep.test(lines[i + 1]);
  }

  function isBlockStart(lines, i) {
    const l = lines[i];
    return RE.fence.test(l) || RE.heading.test(l) || RE.hr.test(l) || RE.quote.test(l) || (RE.item.test(l) && RE.item.exec(l)[3] !== undefined) || isTableStart(lines, i);
  }

  function closingFence(ch, n) {
    return new RegExp('^ {0,3}' + (ch === '`' ? '`' : '~') + '{' + n + ',}[ \\t]*$');
  }

  function parseList(lines, i) {
    const items = [];
    while (i < lines.length) {
      const m = RE.item.exec(lines[i]);
      if (!m) break;
      const indent = m[1].length;
      const marker = m[2];
      const ordered = /\d/.test(marker);
      const offset = indent + marker.length + 1;
      const body = [m[3] || ''];
      i++;
      while (i < lines.length) {
        const l = lines[i];
        if (!l.trim()) {
          let j = i + 1;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && RE.item.test(lines[j])) { i = j; break; }
          if (j < lines.length && spaces(lines[j]) >= 2) { body.push(''); i++; continue; }
          break;
        }
        if (RE.item.test(l)) break;
        const sp = spaces(l);
        if (sp >= 2) {
          const d = l.slice(Math.min(sp, offset));
          body.push(d);
          i++;
          const fm = RE.fence.exec(d);
          if (fm) {
            const close = closingFence(fm[1][0], fm[1].length);
            while (i < lines.length) {
              const x = lines[i];
              const dx = x.slice(Math.min(spaces(x), offset));
              body.push(dx);
              i++;
              if (close.test(dx)) break;
            }
          }
          continue;
        }
        if (!isBlockStart(lines, i)) { body.push(l); i++; continue; }
        break;
      }
      items.push({ indent, ordered, start: ordered ? parseInt(marker, 10) : 1, body });
    }
    return [items, i];
  }

  function itemHtml(it) {
    let text = it.body.join('\n').replace(/\s+$/, '');
    let task = '';
    const tm = /^\[([ xX])\][ \t]+/.exec(text);
    if (tm) {
      task = '<input type="checkbox" disabled' + (tm[1] === ' ' ? '' : ' checked') + '> ';
      text = text.slice(tm[0].length);
    }
    const lines = text.split('\n');
    const block = lines.length > 1 && (lines.some((l) => !l.trim()) || lines.some((l, k) => k > 0 && (RE.fence.test(l) || RE.quote.test(l) || isTableStart(lines, k) || RE.heading.test(l))));
    return { task: !!task, html: task + (block ? render(text) : inline(text)) };
  }

  function listHtml(items) {
    let html = '';
    const stack = [];
    const open = (it) => {
      const tag = it.ordered ? 'ol' : 'ul';
      html += '<' + tag + (it.ordered && it.start !== 1 ? ' start="' + it.start + '"' : '') + '>';
      stack.push({ indent: it.indent, tag });
    };
    for (const it of items) {
      while (stack.length > 1 && it.indent < stack[stack.length - 1].indent) html += '</li></' + stack.pop().tag + '>';
      const top = stack[stack.length - 1];
      if (!top) open(it);
      else if (it.indent > top.indent) open(it);
      else {
        html += '</li>';
        const tag = it.ordered ? 'ol' : 'ul';
        if (top.tag !== tag) { html += '</' + stack.pop().tag + '>'; open(it); }
      }
      const r = itemHtml(it);
      html += '<li' + (r.task ? ' class="task"' : '') + '>' + r.html;
    }
    while (stack.length) html += '</li></' + stack.pop().tag + '>';
    return html;
  }

  function render(src) {
    const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n').map(untab);
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }

      let m = RE.fence.exec(line);
      if (m) {
        const close = closingFence(m[1][0], m[1].length);
        const ind = spaces(line);
        const buf = [];
        i++;
        let closed = false;
        while (i < lines.length) {
          if (close.test(lines[i])) { closed = true; i++; break; }
          buf.push(lines[i].slice(Math.min(ind, spaces(lines[i]))));
          i++;
        }
        out.push(codeBlock(m[2] || '', buf.join('\n'), closed));
        continue;
      }
      m = RE.heading.exec(line);
      if (m) { const n = m[1].length; out.push('<h' + n + '>' + inline(m[2]) + '</h' + n + '>'); i++; continue; }
      if (RE.hr.test(line)) { out.push('<hr>'); i++; continue; }
      if (RE.quote.test(line)) {
        const buf = [];
        while (i < lines.length && lines[i].trim() && (RE.quote.test(lines[i]) || !isBlockStart(lines, i))) {
          buf.push(lines[i].replace(RE.quote, ''));
          i++;
        }
        out.push('<blockquote>' + render(buf.join('\n')) + '</blockquote>');
        continue;
      }
      if (isTableStart(lines, i)) {
        const head = cells(line);
        const al = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /^-+:$/.test(c) ? 'right' : ''));
        const cls = (k) => (al[k] ? ' class="al-' + al[k] + '"' : '');
        let t = '<div class="table-wrap"><table><thead><tr>' + head.map((c, k) => '<th' + cls(k) + '>' + inline(c) + '</th>').join('') + '</tr></thead><tbody>';
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          const row = cells(lines[i]);
          t += '<tr>' + head.map((_, k) => '<td' + cls(k) + '>' + inline(row[k] || '') + '</td>').join('') + '</tr>';
          i++;
        }
        out.push(t + '</tbody></table></div>');
        continue;
      }
      if (RE.item.test(line) && RE.item.exec(line)[3] !== undefined) {
        const [items, j] = parseList(lines, i);
        out.push(listHtml(items));
        i = j;
        continue;
      }
      const buf = [line.trim()];
      i++;
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) { buf.push(lines[i].trim()); i++; }
      out.push('<p>' + inline(buf.join('\n')) + '</p>');
    }
    return out.join('');
  }

  // QuantiMD is kept as an alias so a cached pre-rebrand app.js still finds the renderer.
  root.QuantyMD = root.QuantiMD = { render, inline, esc };
})(typeof globalThis !== 'undefined' ? globalThis : window);
