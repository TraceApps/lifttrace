/**
 * The workout editor's header is back, the name box and Save. The name box
 * kept a text field's own width, so on a screen narrower than about 400 px
 * Save sat past the right edge (#172). It now shrinks; Save and back don't.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const src = readFileSync(new URL('../src/routes/WorkoutEditor.svelte', import.meta.url), 'utf8');
const rule = (sel) => (src.match(new RegExp(`\\n\\s*\\${sel} \\{([^}]*)\\}`)) || [])[1] || '';

test('the name box shrinks and Save stays on screen', () => {
  assert.match(rule('.title-input'), /flex: 1; min-width: 0;/);
  assert.match(rule('.save-btn'), /flex-shrink: 0;/);
  assert.match(rule('.back-btn'), /flex-shrink: 0;/);
});

test('Save is said in the app language', () => {
  assert.match(src, /\{saving \? \$_\('common\.saving'\) : \$_\('common\.save'\)\}/);
  assert.doesNotMatch(src, /'Saving\.\.\.'/);
});
