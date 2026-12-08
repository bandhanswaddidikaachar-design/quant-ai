/* Quanty markdown renderer. Escape-first: model output never becomes raw HTML.
   Exposes globalThis.QuantyMD = { render, inline, esc, highlight } (also as the pre-rebrand QuantiMD). */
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

  // ---- Syntax highlighting ----
  // Escape-first like the rest of this file: the source is cut into tokens, each token is esc()'d and
  // wrapped in a fixed tk-* class, and text between tokens is esc()'d as-is. The output's textContent
  // is therefore exactly the source, so Copy and Preview are unaffected. Patterns avoid lookbehind
  // (Safari < 16.4) and accept end-of-input, so a half-streamed block still renders.
  const HL_MAX = 20000;
  const EOF = '(?![\\s\\S])';
  const words = (s) => new Set(s.split(' '));
  const nextCh = (s, i) => { while (i < s.length && /\s/.test(s[i])) i++; return s[i] || ''; };
  const wsBefore = (s, i) => i === 0 || /\s/.test(s[i - 1]);

  function sp(kw, lit, o) {
    o = o || {};
    return { kw: words(kw), lit: words(lit), types: o.types ? words(o.types) : null, fns: o.fns ? words(o.fns) : null, cap: !!o.cap, ci: !!o.ci };
  }
  // Identifier classifier. Returns a tk-* suffix, or '' for plain text.
  function idf(spec) {
    return (t, s, i, e) => {
      if (s[i - 1] === '.') return nextCh(s, e) === '(' ? 'fn' : ''; // property access is never a keyword
      const k = spec.ci ? t.toUpperCase() : t;
      if (spec.kw.has(k)) return 'kw';
      if (spec.lit.has(k)) return 'lit';
      if (spec.types && spec.types.has(t)) return 'type';
      if (spec.fns && spec.fns.has(t)) return 'fn';
      if (nextCh(s, e) === '(') return 'fn';
      return spec.cap && /^[A-Z]\w*[a-z]/.test(t) ? 'type' : '';
    };
  }
  const id = (spec, re) => ({ r: re || /[A-Za-z_$][\w$]*/, f: idf(spec) });

  // Rule: { c: class, r: RegExp without capture groups, f?: hook(text, src, start, end, state) -> class | '' | null
  // (null = not a token here; rescan from the next char), pre?: RegExp for a leading part emitted plain }.
  const T = {
    slash: { c: 'com', r: /\/\/.*/ },
    block: { c: 'com', r: new RegExp('/\\*[\\s\\S]*?(?:\\*/|' + EOF + ')') },
    hash: { c: 'com', r: /#.*/ },
    hashWs: { c: 'com', pre: /^[ \t]*/, r: /(?:^|[ \t])#[^\n]*/ },
    dq: { c: 'str', r: /"(?:[^"\\\n]|\\.)*"?/ },
    sq: { c: 'str', r: /'(?:[^'\\\n]|\\.)*'?/ },
    chr: { c: 'str', r: /'(?:[^'\\\n]|\\.){1,10}'/ },
    dqm: { c: 'str', r: /"(?:[^"\\]|\\[\s\S])*"?/ },
    sqm: { c: 'str', r: /'(?:[^'\\]|\\[\s\S])*'?/ },
    tpl: { c: 'str', r: /`(?:[^`\\]|\\[\s\S])*`?/ },
    tq: { c: 'str', r: new RegExp('"""[\\s\\S]*?(?:"""|' + EOF + ')') },
    num: { c: 'num', r: /\b(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)(?:[a-zA-Z_]\w*)?/ },
    anno: { c: 'meta', r: /@[A-Za-z_][\w.]*/ },
  };

  function clike(spec, o) {
    o = o || {};
    const r = (o.extra || []).concat([T.slash, T.block]);
    if (o.pre) r.push({ c: 'meta', pre: /^[ \t]*/, r: /^[ \t]*#[ \t]*[A-Za-z]+/ });
    if (o.hash) r.push(T.hash);
    if (o.tq) r.push(T.tq);
    r.push(T.dq, o.sq ? T.sq : T.chr);
    if (o.tpl) r.push(T.tpl);
    if (o.vars) r.push({ c: 'var', r: /\$[A-Za-z_]\w*/ });
    r.push(T.anno, T.num, id(spec));
    return r;
  }

  function css(scss) {
    const r = [T.block];
    if (scss) r.push(T.slash, { c: 'var', r: /\$[A-Za-z_][\w-]*/ });
    r.push(T.dq, T.sq, { c: 'meta', r: /@[\w-]+/ },
      { r: /#[\da-fA-F]{3,8}\b/, f: (t, s, i, e, st) => (st.depth > 0 ? 'num' : null) },
      { c: 'kw', r: /!important\b/ },
      { r: /[{}]/, f: (t, s, i, e, st) => { st.depth = Math.max(0, st.depth + (t === '{' ? 1 : -1)); return ''; } },
      { c: 'num', r: /(?:\b\d+(?:\.\d+)?|\.\d+)(?:%|[a-zA-Z]+)?/ },
      { r: /-{0,2}[A-Za-z_][\w-]*/, f: (t, s, i, e, st) => {
        const n = nextCh(s, e);
        if (n === '(') return 'fn';
        if (st.depth === 0) return 'tag';
        if (n === ':') return 'attr';
        return t.startsWith('--') ? 'var' : '';
      } });
    return r;
  }

  const JS_KW = 'break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield async await as interface type enum implements private protected public readonly declare namespace abstract keyof satisfies infer is override';
  const LANGS = {
    js: () => [T.slash, T.block, T.dq, T.sq, T.tpl, T.anno, T.num,
      id(sp(JS_KW, 'true false null undefined NaN Infinity', { types: 'string number boolean any unknown never object symbol bigint', cap: true }))],
    c: () => clike(sp('auto break case char class const constexpr continue default delete do double else enum explicit extern float for friend goto if inline int long namespace new noexcept operator private protected public register return short signed sizeof static struct switch template this throw try typedef typename union unsigned using virtual void volatile while bool override final', 'true false NULL nullptr', { cap: true }), { pre: true }),
    java: () => clike(sp('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record yield sealed permits', 'true false null', { cap: true })),
    cs: () => clike(sp('abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw try typeof uint ulong unchecked unsafe ushort using var virtual void volatile while get set init record yield', 'true false null', { cap: true }), { pre: true }),
    go: () => clike(sp('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var', 'true false nil iota', { types: 'bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any', cap: true }), { tpl: true }),
    kotlin: () => clike(sp('as break class continue do else for fun if in interface is object package return super this throw try typealias typeof val var when while by catch constructor finally get import init set where abstract annotation companion data enum external final inline inner internal lateinit open operator out override private protected public sealed suspend vararg', 'true false null', { cap: true }), { tq: true }),
    swift: () => clike(sp('associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private protocol public rethrows static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat return switch where while as catch is throw throws try async await some any self Self super override mutating final lazy weak', 'true false nil', { cap: true }), { tq: true }),
    php: () => clike(sp('abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty extends final finally fn for foreach function global goto if implements include include_once instanceof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while yield', 'true false null TRUE FALSE NULL', { cap: true }), { hash: true, sq: true, vars: true, extra: [{ c: 'meta', r: /<\?(?:php|=)?|\?>/ }] }),
    python: () => [T.hash,
      { c: 'str', r: new RegExp('(?:[rRbBuUfF]{1,2})?(?:"""[\\s\\S]*?(?:"""|' + EOF + ")|'''[\\s\\S]*?(?:'''|" + EOF + '))') },
      { c: 'str', r: /(?:[rRbBuUfF]{1,2})?(?:"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)/ },
      T.anno, T.num,
      id(sp('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case', 'True False None', { cap: true }), /[A-Za-z_]\w*/)],
    sh: () => [T.hashWs, T.dqm, { c: 'str', r: /'[^']*'?/ },
      { c: 'var', r: /\$(?:\{[^}\n]*\}?|[A-Za-z_]\w*|[\d#?$!@*-])/ },
      { r: /--?[A-Za-z][\w-]*/, f: (t, s, i) => (wsBefore(s, i) ? 'attr' : '') },
      T.num,
      id(sp('if then else elif fi for while until do done case esac in function select time return break continue local export readonly declare unset shift source alias set trap exit eval exec', 'true false', { fns: 'echo printf cd pwd read test sudo' }), /[A-Za-z_][\w-]*/)],
    sql: () => [{ c: 'com', r: /--.*/ }, T.block, { c: 'str', r: /'(?:[^']|'')*'?/ }, { c: 'attr', r: /"(?:[^"]|"")*"?|`[^`]*`?/ },
      { r: /@\w+|\$\d+|:[A-Za-z_]\w*/, f: (t, s, i) => (s[i - 1] === ':' ? null : 'var') },
      T.num,
      id(sp('SELECT FROM WHERE AND OR NOT INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE DROP ALTER ADD COLUMN INDEX VIEW JOIN INNER LEFT RIGHT FULL OUTER CROSS ON AS GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL DISTINCT CASE WHEN THEN ELSE END IS IN EXISTS BETWEEN LIKE PRIMARY KEY FOREIGN REFERENCES DEFAULT UNIQUE CHECK CONSTRAINT IF BEGIN COMMIT ROLLBACK TRANSACTION WITH RETURNING ASC DESC REPLACE TRIGGER PROCEDURE FUNCTION RETURNS DECLARE CAST INTEGER INT TEXT VARCHAR CHAR BOOLEAN DATE TIMESTAMP REAL FLOAT DOUBLE NUMERIC DECIMAL BLOB SERIAL AUTOINCREMENT CONFLICT DO NOTHING USING EXPLAIN PRAGMA GRANT REVOKE', 'NULL TRUE FALSE', { ci: true }), /[A-Za-z_]\w*/)],
    rust: () => [T.slash, T.block,
      { c: 'str', r: /b?r#*"(?:[^"\\]|\\[\s\S])*"?#*|b?"(?:[^"\\]|\\[\s\S])*"?/ },
      { c: 'str', r: /b?'(?:[^'\\\n]|\\(?:u\{[\da-fA-F]{1,6}\}|.))'/ },
      { c: 'type', r: /'[A-Za-z_]\w*/ },
      { c: 'meta', r: /#!?\[[^\]\n]*\]?/ },
      { c: 'fn', r: /[A-Za-z_]\w*!(?!=)/ },
      T.num,
      id(sp('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while', 'true false', { types: 'i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str', cap: true }), /[A-Za-z_]\w*/)],
    ruby: () => [T.hash, T.dqm, T.sqm,
      { r: /:[A-Za-z_]\w*[?!]?/, f: (t, s, i) => (s[i - 1] === ':' ? null : 'lit') },
      { c: 'var', r: /@@?[A-Za-z_]\w*|\$[A-Za-z_]\w*/ },
      T.num,
      id(sp('alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require', 'true false nil', { cap: true }), /[A-Za-z_]\w*[?!]?/)],
    yaml: () => [T.hashWs,
      { c: 'attr', pre: /^[ \t]*(?:-[ \t]+)*/, r: /^[ \t]*(?:-[ \t]+)*[^\s#:'"{}[\],&*!|>%@`-][^:#\n]*?(?=:(?:[ \t]|$))/ },
      { c: 'meta', r: /^(?:---|\.\.\.)(?=[ \t]*$)/ },
      T.dq, { c: 'str', r: /'(?:[^'\n]|'')*'?/ },
      { r: /[&*][A-Za-z_][\w-]*/, f: (t, s, i) => (wsBefore(s, i) ? 'var' : null) },
      T.num,
      id(sp('', 'true false null yes no on off True False Null TRUE FALSE NULL'), /[A-Za-z_][\w-]*/)],
    toml: () => [{ c: 'com', pre: /^[ \t]*/, r: /(?:^|[ \t])[#;][^\n]*/ },
      { c: 'tag', pre: /^[ \t]*/, r: /^[ \t]*\[[^\]\n]*\]?\]?/ },
      { c: 'attr', pre: /^[ \t]*/, r: /^[ \t]*[\w."'-]+(?=[ \t]*[=:])/ },
      T.tq, T.dq, T.sq, T.num,
      id(sp('', 'true false'), /[A-Za-z_][\w-]*/)],
    json: () => [T.slash, T.block,
      { r: /"(?:[^"\\\n]|\\.)*"?/, f: (t, s, i, e) => (nextCh(s, e) === ':' ? 'attr' : 'str') },
      { c: 'num', r: /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/ },
      id(sp('', 'true false null'), /[A-Za-z_]\w*/)],
    css: () => css(false),
    scss: () => css(true),
    html: () => [{ c: 'com', r: new RegExp('<!--[\\s\\S]*?(?:-->|' + EOF + ')') },
      { c: 'meta', r: new RegExp('<![A-Za-z[][^>]*>?|<\\?[\\s\\S]*?(?:\\?>|' + EOF + ')') },
      { r: /<\/?[A-Za-z][\w:.-]*/, f: (t, s, i, e, st) => { st.tag = true; return 'tag'; } },
      { r: /\/?>/, f: (t, s, i, e, st) => { if (!st.tag) return null; st.tag = false; return 'tag'; } },
      { r: /"[^"]*"?|'[^']*'?/, f: (t, s, i, e, st) => (st.tag ? 'str' : null) },
      { r: /[A-Za-z_:@][\w:.@-]*/, f: (t, s, i, e, st) => (st.tag ? 'attr' : '') },
      { c: 'lit', r: /&(?:#\d+|#x[\da-fA-F]+|[A-Za-z]\w*);/ }],
    diff: () => [{ c: 'meta', r: /^(?:diff |index |--- |\+\+\+ |@@).*/ }, { c: 'add', r: /^\+.*/ }, { c: 'del', r: /^-.*/ }],
  };

  const ALIAS = {};
  [
    ['js', 'js javascript jsx mjs cjs node ts typescript tsx mts cts'],
    ['c', 'c h cpp c++ cc cxx hpp hh objc arduino'],
    ['java', 'java'], ['cs', 'cs csharp c#'], ['go', 'go golang'], ['kotlin', 'kotlin kt kts'], ['swift', 'swift'], ['php', 'php'],
    ['python', 'python py py3 python3'],
    ['sh', 'sh bash shell zsh console shellsession dockerfile docker'],
    ['sql', 'sql sqlite postgres postgresql psql mysql plsql tsql'],
    ['rust', 'rust rs'], ['ruby', 'ruby rb'], ['yaml', 'yaml yml'],
    ['toml', 'toml ini cfg conf properties env dotenv'],
    ['json', 'json jsonc json5 jsonl ndjson webmanifest'],
    ['css', 'css'], ['scss', 'scss less'],
    ['html', 'html htm xhtml xml svg vue svelte xaml plist rss atom'],
    ['diff', 'diff patch'],
  ].forEach(([name, list]) => list.split(' ').forEach((k) => (ALIAS[k] = name)));

  const HL_CACHE = Object.create(null);
  function compiled(name) {
    if (!(name in HL_CACHE)) {
      try {
        const rules = LANGS[name]();
        HL_CACHE[name] = { rules, re: new RegExp(rules.map((x) => '(' + x.r.source + ')').join('|'), 'gm') };
      } catch (e) {
        HL_CACHE[name] = null;
      }
    }
    return HL_CACHE[name];
  }

  // Highlighted, escaped HTML for `code`. Unknown languages and very large blocks come back plain-escaped.
  function highlight(lang, code) {
    const src = String(code == null ? '' : code);
    const name = ALIAS[String(lang || '').toLowerCase()];
    const lx = name && src.length <= HL_MAX ? compiled(name) : null;
    if (!lx) return esc(src);
    try {
      const { rules, re } = lx;
      const st = { depth: 0, tag: false };
      let out = '';
      let last = 0;
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(src))) {
        const at = m.index;
        const text = m[0];
        if (!text) { re.lastIndex = at + 1; continue; }
        let g = 1;
        while (m[g] === undefined) g++;
        const rule = rules[g - 1];
        const end = at + text.length;
        const cls = rule.f ? rule.f(text, src, at, end, st) : rule.c;
        if (cls === null) { re.lastIndex = at + 1; continue; } // not a token here; the char stays in the gap
        const lead = rule.pre ? rule.pre.exec(text)[0].length : 0;
        out += esc(src.slice(last, at + lead));
        out += cls ? '<span class="tk-' + cls + '">' + esc(text.slice(lead)) + '</span>' : esc(text.slice(lead));
        last = end;
      }
      return out + esc(src.slice(last));
    } catch (e) {
      return esc(src);
    }
  }

  function codeBlock(lang, code, closed) {
    const l = lang.toLowerCase().replace(/[^\w+#.-]/g, '').slice(0, 24);
    const looksHtml = /^\s*(<!doctype html|<html[\s>])/i.test(code);
    const looksSvg = /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(code);
    const canPreview = closed && (l === 'html' || l === 'htm' || l === 'svg' || ((l === 'xml' || !l) && (looksSvg || looksHtml)));
    return '<div class="code" data-lang="' + esc(l) + '"><div class="code-head"><span class="code-lang">' + esc(l || 'code') +
      '</span><span class="code-acts">' +
      (canPreview ? '<button type="button" class="code-btn" data-act="preview">Preview</button>' : '') +
      '<button type="button" class="code-btn" data-act="copy">Copy</button></span></div><pre><code>' + highlight(l, code) + '</code></pre></div>';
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
  root.QuantyMD = root.QuantiMD = { render, inline, esc, highlight };
})(typeof globalThis !== 'undefined' ? globalThis : window);
