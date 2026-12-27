/**
 * No screen writes English into the app: every text a component shows goes
 * through $_() (or t()), and every text a library or store shows through
 * say(), so all of it can be translated (#187). Reads each component's parsed
 * markup, so a text inside {a ? 'one' : 'two'} counts too.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'svelte/compiler';
import { eventDescription, scopeDescription } from '../src/lib/source-text.js';
import { MUSCLE_IDS, EQUIPMENT_IDS } from '../src/lib/training-labels.js';

const root = new URL('../src/', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');
const files = readdirSync(root, { recursive: true }).map((f) => String(f).replaceAll('\\', '/'));
const en = JSON.parse(read('i18n/en.json'));
const say = (key) => key.split('.').reduce((o, p) => o?.[p], en);

// The same in every language: names, addresses, examples of an address or a
// genre, code, field names of the OpenID standard, units and abbreviations.
const KEEP = new Set([
  'LiftTrace', 'TraceApps', 'NutriTrace', '(AGPL-3.0)', 'RGB', '#rrggbb', '/api/mcp', 'write:workouts', 'nt_pat_…',
  'Subsonic (Navidrome, Airsonic, Gonic)', 'console.anthropic.com', 'platform.openai.com', 'aistudio.google.com',
  'docker-compose pull && docker-compose up -d', 'name', 'you@example.com', 'Ambient / Downtempo', 'xxxx-xxxx-xxxx-xxxx',
  'issuer:', 'authorization_endpoint:', 'token_endpoint:', 'end_session_endpoint:', 'client_secret_post', 'client_secret_basic',
  'kg', 'lbs', 'cm', 'ft', 'in', 'km', 'mi', 'MB', 'OK',
  'URL:', 'OIDC', 'SSO', 'PWA', 'Android', ':providerId',
]);
const isEnglish = (s) => {
  const text = s.replace(/\s+/g, ' ').trim();
  return /\p{L}{2,}/u.test(text) && !KEEP.has(text) && !/^https?:\/\/|^(gemini|claude|gpt)-[\w.-]+$/.test(text);
};

const SHOWN = /^(title|placeholder|alt|aria-label|aria-description|aria-roledescription|aria-valuetext|label|subtitle|description|confirmText|cancelText|message|hint|\w+Label)$/;
const isIcon = (el) => (el.attributes || []).some((a) => a.name === 'class' && JSON.stringify(a.value).includes('material-symbols'));

/** Strings an expression can put on screen: not what it compares, looks up or passes on. */
function* shownStrings(e) {
  if (!e) return;
  if (e.type === 'Literal') { if (typeof e.value === 'string') yield e.value; }
  else if (e.type === 'TemplateLiteral') { for (const q of e.quasis) yield q.value.cooked || ''; for (const x of e.expressions) yield* shownStrings(x); }
  else if (e.type === 'ConditionalExpression') { yield* shownStrings(e.consequent); yield* shownStrings(e.alternate); }
  else if (e.type === 'LogicalExpression') { if (e.operator !== '&&') yield* shownStrings(e.left); yield* shownStrings(e.right); }
  else if (e.type === 'BinaryExpression' && e.operator === '+') { yield* shownStrings(e.left); yield* shownStrings(e.right); }
}

function englishIn(source) {
  const found = [];
  const add = (s) => { if (isEnglish(s)) found.push(s.replace(/\s+/g, ' ').trim()); };
  const walk = (n, icon) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const x of n) walk(x, icon); return; }
    if (n.type === 'Text') { if (!icon) add(n.data); return; }
    if (n.type === 'ExpressionTag' || n.type === 'HtmlTag') { if (!icon) for (const s of shownStrings(n.expression)) add(s.replace(/<[^>]*>/g, ' ')); return; }
    if (n.type === 'StyleDirective') return;
    if (n.type === 'Attribute') {
      if (!SHOWN.test(n.name) || n.value === true) return;
      for (const v of [n.value].flat()) { if (v.type === 'Text') add(v.data); else for (const s of shownStrings(v.expression)) add(s); }
      return;
    }
    // Pop-ups and questions, from the script or an inline handler.
    if (n.type === 'CallExpression') {
      const name = n.callee?.name;
      if (/^(showError|showSuccess|showInfo|showWarning|showToast|alert|confirm|prompt)$/.test(name || '')) for (const s of shownStrings(n.arguments[0])) add(s);
      if (name === 'confirmDialog' && n.arguments[0]?.type === 'ObjectExpression') {
        for (const p of n.arguments[0].properties) if (/^(title|message|confirmText|cancelText)$/.test(p.key?.name || '')) for (const s of shownStrings(p.value)) add(s);
      }
    }
    const inIcon = n.name === 'pre' || n.name === 'code' || n.name === 'style' || n.type === 'StyleSheet' || (n.attributes ? isIcon(n) : icon && n.type !== 'RegularElement');
    for (const [k, v] of Object.entries(n)) if (k !== 'parent' && k !== 'metadata' && k !== 'css') walk(v, inIcon);
  };
  const ast = parse(source, { modern: true });
  walk([ast.fragment, ast.instance, ast.module], false);
  return found;
}

test('no component shows a text that cannot be translated', () => {
  const left = files.filter((f) => f.endsWith('.svelte')).flatMap((f) => englishIn(read(f)).map((s) => `${f}: ${s}`));
  assert.deepEqual(left, []);
});

test('the check sees English in text, attributes, expressions and pop-ups, and nothing else', () => {
  const src = `<script>
      showError(e.message || 'Save failed');
      confirmDialog({ title: 'Sure?', message: $_('a.b') });
      const id = 'not shown';
    </script>
    <b title="Close it" class="big">Hello</b>
    {kind === 'one' ? 'set' : 'sets'}
    <img alt={\`Photo of \${name}\`} src="a photo.png">
    <span class="material-symbols-rounded">close</span>
    <i style:transform={\`rotate(\${n}deg)\`}>{$_('x.y', { default: 'Fine' })} kg</i>`;
  assert.deepEqual(englishIn(src).sort(), ['Close it', 'Hello', 'Photo of', 'Save failed', 'Sure?', 'set', 'sets']);
});

test('the English beside each say() is the text in en.json', () => {
  let seen = 0;
  for (const f of files.filter((x) => /\.(js|svelte)$/.test(x))) {
    for (const [, key, quoted] of read(f).matchAll(/\bsay\('([\w.]+)',\s*('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")/g)) {
      assert.equal(say(key), new Function(`return ${quoted}`)(), `${f}: ${key}`);
      seen++;
    }
    // A text with values has no plain English to compare: its key must exist.
    for (const [, key] of read(f).matchAll(/\bsay\('([\w.]+)'/g)) assert.equal(typeof say(key), 'string', `${f}: ${key}`);
  }
  assert.ok(seen > 50);
});

test('every muscle and equipment name the app can translate is in en.json', () => {
  for (const id of MUSCLE_IDS) assert.equal(typeof say(`training.muscles.${id}`), 'string', id);
  for (const id of EQUIPMENT_IDS) assert.equal(typeof say(`training.equipment.${id}`), 'string', id);
});

test('the token scopes and webhook events the server describes are in en.json, in the same words', () => {
  const server = (f) => readFileSync(new URL(`../server/lib/${f}`, import.meta.url), 'utf8');
  const listed = (src, id) => [...src.matchAll(new RegExp(`^\\s+'(${id})':\\s+('(?:[^'\\\\]|\\\\.)*'|"[^"]*"),$`, 'gm'))];
  const scopes = listed(server('api-tokens.js'), 'mcp:\\w+');
  const events = listed(server('webhooks.js'), '[a-z_]+\\.[a-z_]+');
  assert.ok(scopes.length >= 3 && events.length >= 6);
  // `sent` is empty, so a new one with no key of its own fails here.
  for (const [, id, text] of scopes) assert.equal(scopeDescription(id, '', say), new Function(`return ${text}`)(), id);
  for (const [, id, text] of events) assert.equal(eventDescription(id, '', say), new Function(`return ${text}`)(), id);
});
