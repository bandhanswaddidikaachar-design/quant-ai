// node:test suite for the escape-first syntax highlighter in worker/public/md.js.
// Run: node --test worker/tests/highlight.node-test.mjs
// Named *.node-test.mjs so the repo-root vitest include does not pick it up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

await import('../public/md.js');
const { highlight, render, esc } = globalThis.QuantyMD;

// Strip the highlighter's span tags and unescape entities in one pass, so the result must equal the
// source exactly (this is what the Copy button's textContent sees).
const decode = (h) => h
  .replace(/<[^>]+>/g, '')
  .replace(/&(amp|lt|gt|quot|#39);/g, (m, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[k]));

test('(a) textContent round-trip across ~10 languages', () => {
  const cases = {
    js: 'const a = `x${1}`; // hi\nfunction f(x) { return x.map(y => y * 2) } /* c */',
    ts: 'interface A { b: string }\nlet x: number = 0x1F;',
    python: 'def f(a):\n    """doc"""\n    return f"{a}" # c\nprint(True)',
    sh: 'echo $# ${#v} "$HOME" # c\nls -la',
    sql: "SELECT id, name FROM users WHERE x = 'a''b' -- c",
    rust: 'fn main<\'a>() { println!("hi"); let c = \'x\'; }',
    json: '{"a": 1, "b": [true, null, "s"]}',
    css: '.a:hover { color: #fff; --x: 2px } @media (x) {}',
    html: '<!doctype html><p class="a">"text" &amp; <b>x</b></p><!-- c -->',
    yaml: 'key: value\n- name: x # c\nn: 3',
    diff: '@@ -1 +1 @@\n-a\n+b',
  };
  for (const [lang, src] of Object.entries(cases)) {
    assert.equal(decode(highlight(lang, src)), src, 'round-trip: ' + lang);
  }

  // sh: $# and ${#v} are shell parameters, never comments.
  const sh = highlight('sh', 'echo $# ${#v}');
  assert.match(sh, /<span class="tk-var">\$#<\/span>/);
  assert.match(sh, /<span class="tk-var">\$\{#v\}<\/span>/);
  assert.doesNotMatch(sh, /tk-com/);

  // json: object keys are attributes, string values are strings.
  const json = highlight('json', '{"a": 1, "b": "s"}');
  assert.match(json, /<span class="tk-attr">&quot;a&quot;<\/span>/);
  assert.match(json, /<span class="tk-str">&quot;s&quot;<\/span>/);
});

test('(b) XSS: no raw tags, every "<" is a highlighter span', () => {
  const js = highlight('js', '<script>alert(1)</script>');
  const html = highlight('html', '<img src=x onerror=alert(1)>');
  for (const out of [js, html]) {
    assert.ok(!out.includes('<script'), 'no raw <script');
    assert.ok(!out.includes('<img'), 'no raw <img');
    const minusSpans = out
      .replace(/<span class="tk-[a-z]+">/g, '')
      .replace(/<\/span>/g, '');
    assert.ok(!minusSpans.includes('<'), 'every "<" belongs to a span: ' + out);
  }
});

test('(c) unknown language returns exactly esc(source)', () => {
  const src = '<b> & "x"';
  assert.equal(highlight('nope', src), esc(src));
  assert.equal(highlight(undefined, src), esc(src));
});

test('(d) input over 20000 chars returns plain-escaped, no spans', () => {
  const src = 'a'.repeat(20001);
  const out = highlight('js', src);
  assert.equal(out, esc(src));
  assert.ok(!out.includes('span'));
});

test('(e) unterminated block comment / string still round-trips (streaming)', () => {
  const cases = [
    ['js', 'let x = 1; /* never closed'],
    ['js', 'let s = "never closed'],
    ['js', "let s = 'nope"],
    ['python', 'x = """never closed'],
    ['html', '<div class="x"'],
  ];
  for (const [lang, src] of cases) {
    assert.equal(decode(highlight(lang, src)), src, 'streaming round-trip: ' + lang + ' ' + src);
  }
  assert.match(highlight('js', '/* never closed'), /tk-com/);
  assert.match(highlight('js', '"never closed'), /tk-str/);
});

test('(f) render highlights a js fence and keeps the Copy button markup', () => {
  const out = render('```js\nconst a = 1\n```');
  assert.ok(out.includes('<span class="tk-kw">const</span>'));
  assert.ok(out.includes('<button type="button" class="code-btn" data-act="copy">Copy</button>'));
  assert.ok(out.includes('<span class="code-acts">'));
});

test('(g) 10k-char adversarial inputs finish under 500 ms total', () => {
  const inputs = {
    js: '/*'.repeat(5000),
    html: '<a b="c">'.repeat(1111) + "'".repeat(5000),
    sh: '${a#'.repeat(2500),
    python: '"""'.repeat(3333),
    css: '{'.repeat(3500) + ':'.repeat(3500),
    sql: "'".repeat(5000) + '--'.repeat(2500),
    rust: 'r#"'.repeat(2500),
    json: '"'.repeat(5000) + '\\'.repeat(5000),
    yaml: '- '.repeat(5000) + ':'.repeat(5000),
    toml: 'a#;'.repeat(3333),
    diff: '+-'.repeat(5000),
    c: '#'.repeat(5000) + '<'.repeat(5000),
  };
  const t0 = Date.now();
  for (const [lang, src] of Object.entries(inputs)) highlight(lang, src);
  const ms = Date.now() - t0;
  assert.ok(ms < 500, 'adversarial highlight took ' + ms + ' ms');
});

test('(h) app.css defines every --tk-* var 3x and every .tk-* class rule', () => {
  const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');
  const names = ['com', 'str', 'num', 'kw', 'lit', 'type', 'fn', 'attr', 'tag', 'var', 'meta', 'add', 'del'];
  for (const n of names) {
    const v = '--tk-' + n;
    const count = css.split(v).length - 1;
    assert.ok(count >= 3, v + ' defined ' + count + ' times (need >= 3)');
    assert.match(css, new RegExp('\\.tk-' + n + '\\{'), '.tk-' + n + ' rule present');
  }
});
