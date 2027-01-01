// A name or address put into a translated sentence that is shown as HTML
// ({@html $_(…, { values })}) must go through escapeHtml: a program, an
// exercise or a person named `<img onerror=…>` would otherwise run in the
// reader's browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeHtml } from '../src/lib/escape-html.js';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
function files(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (name.endsWith('.svelte')) out.push(p);
  }
  return out;
}

test('escapeHtml leaves no markup', () => {
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml("Sam's & Kim"), 'Sam&#39;s &amp; Kim');
});

test('every value in a sentence shown as HTML is escaped', () => {
  const bad = [];
  for (const p of files(src)) {
    const lines = readFileSync(p, 'utf8').split('\n');
    lines.forEach((line, i) => {
      const m = line.match(/\{@html \$_\([^)]*values:\s*\{(.*)\}\s*\}\s*\)\s*\}/);
      if (!m) return;
      // Each value: an escapeHtml(…) call, alone or inside a template, a number, a translated text, or fixed markup.
      const values = m[1];
      // A number, or another translated text, carries no markup of a person's own.
      const dynamic = values.replace(/\$\{Number\([^()]*\)\}/g, '').replace(/\$\{\$_\('[^']*'\)\}/g, '').replace(/(\$\{)?escapeHtml\((?:[^()]|\([^()]*\))*\)(\})?/g, '').replace(/'[^']*'/g, '');
      if (/\$\{|:\s*[A-Za-z_]|\{\s*[A-Za-z_]+\s*$|^\s*[A-Za-z_]+\s*$/.test(dynamic)) bad.push(`${p.slice(src.length + 1)}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, []);
});
