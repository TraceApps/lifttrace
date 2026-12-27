/**
 * Every setting can be found by its own name in the Settings search.
 *
 * The search looks through the labels listed in src/lib/setting-labels.js, in
 * the app's language, and the extra words in SECTION_KEYWORDS. This reads
 * every setting label and heading in each section's component and checks the
 * list holds it, so a new setting can't be left out of the search.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { SETTING_LABELS } from '../src/lib/setting-labels.js';

const file = (name) => new URL(`../src/components/settings/${name}.svelte`, import.meta.url);
const page = readFileSync(new URL('../src/routes/Settings.svelte', import.meta.url), 'utf8');
const en = JSON.parse(readFileSync(new URL('../src/i18n/en.json', import.meta.url), 'utf8'));
const inside = (src) => [...src.matchAll(/<(Settings\w+)\b/g)].map((m) => m[1]).filter((n) => existsSync(file(n)));

/** Section to the source of the components it shows, and of those inside them. */
function sections() {
  const out = {};
  const parts = page.split(/\{(?:#|:else )if currentSection === '(\w+)'\}/).slice(1);
  for (let i = 0; i < parts.length; i += 2) {
    // The last one is inline, and the whole list of sections follows it.
    if (parts[i] === 'serverConnection') continue;
    const names = new Set(inside(parts[i + 1]));
    for (const n of names) for (const more of inside(readFileSync(file(n), 'utf8'))) names.add(more);
    out[parts[i]] = [...names].map((n) => readFileSync(file(n), 'utf8'));
  }
  return out;
}

test('every setting can be found by its name in the Settings search', () => {
  const found = Object.entries(sections());
  assert.ok(found.length >= 18, 'found the sections');
  const inUse = new Set(), missing = [];
  for (const [section, sources] of found) {
    for (const src of sources) for (const line of src.split('\n')) {
      if (!/setting-label|settings-group-heading|sub-label|<SettingRow/.test(line)) continue;
      for (const [, key] of line.matchAll(/\$_\('([a-zA-Z0-9_.]+)'/g)) {
        inUse.add(`${section} ${key}`);
        if (!SETTING_LABELS[section]?.includes(key)) missing.push(`${section}: '${key}'`);
      }
    }
  }
  assert.ok(inUse.size > 100, 'found the labels');
  assert.deepEqual(missing, [], `Add these to src/lib/setting-labels.js:\n${missing.join('\n')}`);
  for (const [section, keys] of Object.entries(SETTING_LABELS)) for (const key of keys) {
    assert.ok(inUse.has(`${section} ${key}`), `${section}: ${key} is no longer a setting there, take it out of src/lib/setting-labels.js`);
    assert.equal(typeof key.split('.').reduce((o, k) => o?.[k], en), 'string', `${key} is in en.json`);
  }
});
